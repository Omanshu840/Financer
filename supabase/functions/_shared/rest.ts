// Minimal dependency-free client for PostgREST + Auth, used by Edge Functions.
// Avoids fetching third-party modules at boot and keeps the bundle tiny.
import { serviceKey } from './http.ts';

const BASE = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '');

export class RestError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

function headers(authBearer: string, apikey: string, extra: Record<string, string> = {}) {
  return { apikey, Authorization: `Bearer ${authBearer}`, 'Content-Type': 'application/json', ...extra };
}

async function handle<T>(res: Response): Promise<T> {
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new RestError(res.status, body?.code, body?.message ?? `HTTP ${res.status}`);
  return body as T;
}

/** Service-role client. Bypasses RLS: callers must derive user identity from verified credentials. */
export const admin = {
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const k = serviceKey();
    return fetch(`${BASE}/rest/v1/rpc/${fn}`, { method: 'POST', headers: headers(k, k), body: JSON.stringify(args) }).then(handle<T>);
  },
  select<T>(table: string, query: string): Promise<T[]> {
    const k = serviceKey();
    return fetch(`${BASE}/rest/v1/${table}?${query}`, { headers: headers(k, k) }).then(handle<T[]>);
  },
  insert(table: string, row: Record<string, unknown>): Promise<void> {
    const k = serviceKey();
    return fetch(`${BASE}/rest/v1/${table}`, {
      method: 'POST', headers: headers(k, k, { Prefer: 'return=minimal' }), body: JSON.stringify(row),
    }).then(async (r) => { await handle(r); });
  },
};

/** Client acting as the end user (RLS enforced). */
export function asUser(jwt: string, apikey: string) {
  return {
    async user(): Promise<{ id: string } | null> {
      const r = await fetch(`${BASE}/auth/v1/user`, { headers: headers(jwt, apikey) });
      if (!r.ok) return null;
      const u = await r.json();
      return u?.id ? { id: u.id } : null;
    },
    select<T>(table: string, query: string): Promise<T[]> {
      return fetch(`${BASE}/rest/v1/${table}?${query}`, { headers: headers(jwt, apikey) }).then(handle<T[]>);
    },
  };
}
