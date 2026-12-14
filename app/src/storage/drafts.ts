import { kv } from './idb';

/**
 * Offline manual-entry queue (TRD §17.4). Each draft has a stable UUID that is
 * also the server transaction id, so a sync retry can never duplicate it.
 * Sync runs only while the app is foregrounded and authenticated.
 */
export interface Draft {
  id: string;
  payload: Record<string, unknown>;
  created_at: string;
  last_error?: string;
}

const key = (ns: string) => `${ns}:drafts`;

export const drafts = {
  async list(ns: string): Promise<Draft[]> {
    return (await kv.get<Draft[]>(key(ns))) ?? [];
  },
  async add(ns: string, d: Draft) {
    const all = await drafts.list(ns);
    await kv.set(key(ns), [...all.filter((x) => x.id !== d.id), d]);
  },
  async remove(ns: string, id: string) {
    const all = await drafts.list(ns);
    await kv.set(key(ns), all.filter((x) => x.id !== id));
  },
  async markError(ns: string, id: string, err: string) {
    const all = await drafts.list(ns);
    await kv.set(key(ns), all.map((x) => (x.id === id ? { ...x, last_error: err } : x)));
  },
};
