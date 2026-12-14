import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { monthOf, type MonthKey } from '@ft/domain';
import { supabase } from './services/supabase';
import { cacheNamespace, config } from './config/env';
import { kv } from './storage/idb';
import { drafts, type Draft } from './storage/drafts';
import { api } from './services/api';
import { invalidateFinancial } from './services/queries';

/**
 * Caching policy — minimise backend calls:
 *  - Data is "fresh" for 5 minutes: mounting a screen, switching bottom-nav
 *    tabs, or refocusing the browser tab never refetches fresh data.
 *  - Focus/reconnect only refetch queries that are already stale (>5 min old),
 *    so a PWA reopened hours later still catches up on new SMS captures.
 *  - Unused data stays in memory for 30 minutes (gcTime) so revisiting a
 *    screen is served from cache instead of refetching.
 *  - Writes go through mutations that invalidate exactly the affected keys;
 *    only queries on screen are refetched, the rest are just marked stale.
 * Financial data stays in memory only (persistent cache is opt-in, TRD §17.3).
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60_000,
      gcTime: 30 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      networkMode: 'offlineFirst',
    },
    mutations: { networkMode: 'always' },
  },
});

interface SessionState {
  session: Session | null;
  loading: boolean;
  recovery: boolean;
  setRecovery(v: boolean): void;
  userId: string | null;
  ns: string | null;
  signOut(force?: boolean): Promise<{ blocked: number } | void>;
  month: MonthKey;
  setMonth(m: MonthKey): void;
  online: boolean;
  pendingDrafts: Draft[];
  refreshDrafts(): Promise<void>;
  syncDrafts(): Promise<void>;
  toast: ToastState | null;
  showToast(t: ToastState): void;
  persistentCache: boolean;
}

export interface ToastState { message: string; actionLabel?: string; onAction?: () => void; ms?: number }

const Ctx = createContext<SessionState | null>(null);

export function useApp(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside provider');
  return v;
}

const PERSIST_KEYS = ['summary', 'series', 'recent', 'budgets', 'profile', 'categories', 'accounts', 'merchants'];

export function AppProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [recovery, setRecovery] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [pendingDrafts, setPending] = useState<Draft[]>([]);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [persistPref, setPersistPref] = useState(false);
  const toastTimer = useRef<number | undefined>(undefined);
  const syncing = useRef(false);

  const userId = session?.user.id ?? null;
  const ns = userId ? cacheNamespace(userId) : null;
  const tz = 'Asia/Kolkata';
  const [month, setMonth] = useState<MonthKey>(() => monthOf(new Date(), tz));

  useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      setSession(s);
      if (event === 'SIGNED_OUT') qc.clear();
      // Remove ?code= from the URL after PKCE exchange, keep the hash route.
      if (window.location.search.includes('code=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      }
    });
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      sub.subscription.unsubscribe();
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, [qc]);

  const showToast = useCallback((t: ToastState) => {
    window.clearTimeout(toastTimer.current);
    setToast(t);
    toastTimer.current = window.setTimeout(() => setToast(null), t.ms ?? 5000);
  }, []);

  const refreshDrafts = useCallback(async () => {
    if (!ns) return setPending([]);
    setPending(await drafts.list(ns));
  }, [ns]);

  const syncDrafts = useCallback(async () => {
    if (!ns || !navigator.onLine || syncing.current || document.visibilityState !== 'visible') return;
    const pending = await drafts.list(ns);
    if (!pending.length) return; // nothing to sync → no network, no refetch
    syncing.current = true;
    let synced = 0;
    try {
      for (const d of pending) {
        try {
          await api.createManual({ ...d.payload, id: d.id });
          await drafts.remove(ns, d.id);
          synced++;
        } catch (e) {
          await drafts.markError(ns, d.id, e instanceof Error ? e.message : String(e));
          if (!navigator.onLine) break;
        }
      }
    } finally {
      syncing.current = false;
      await refreshDrafts();
      if (synced) await invalidateFinancial(qc);
    }
  }, [ns, refreshDrafts, qc]);

  useEffect(() => {
    refreshDrafts();
  }, [refreshDrafts]);

  useEffect(() => {
    if (!ns) return;
    syncDrafts();
    const onVis = () => document.visibilityState === 'visible' && syncDrafts();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', syncDrafts);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', syncDrafts);
    };
  }, [ns, syncDrafts]);

  // Profile-driven preferences.
  useEffect(() => {
    if (!userId) return;
    // Shares the ['profile'] cache entry with useProfile() — one request, not two.
    qc.fetchQuery({ queryKey: ['profile'], queryFn: api.profile }).then((p) => {
      setPersistPref(p.persistent_cache_enabled);
      setMonth(monthOf(new Date(), p.reporting_timezone));
    }).catch(() => undefined);
  }, [userId, qc]);

  // Optional persistent recent-data cache (off by default; needs build flag AND user opt-in).
  const persistentCache = Boolean(config?.persistentCache && persistPref);
  useEffect(() => {
    if (!ns || !persistentCache) return;
    const prefix = `${ns}:cache:`;
    let cancelled = false;
    // Hydrate stale data for offline use.
    (async () => {
      for (const k of PERSIST_KEYS) {
        const entry = await kv.get<{ key: unknown[]; data: unknown; at: number }[]>(prefix + k);
        if (cancelled || !entry) continue;
        for (const e of entry) if (!qc.getQueryData(e.key)) qc.setQueryData(e.key, e.data, { updatedAt: e.at });
      }
    })();
    const unsub = qc.getQueryCache().subscribe((ev) => {
      if (ev.type !== 'updated' || ev.action.type !== 'success') return;
      const root = String(ev.query.queryKey[0]);
      if (!PERSIST_KEYS.includes(root)) return;
      const all = qc.getQueryCache().findAll({ queryKey: [root] })
        .filter((q) => q.state.status === 'success')
        .slice(-6)
        .map((q) => ({ key: q.queryKey as unknown[], data: q.state.data, at: q.state.dataUpdatedAt }));
      kv.set(prefix + root, JSON.parse(JSON.stringify(all))).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [ns, persistentCache, qc]);

  const signOut = useCallback(async (force = false) => {
    if (ns) {
      const pending = await drafts.list(ns);
      if (pending.length && !force) return { blocked: pending.length };
      await kv.purge(ns); // drafts + persistent cache for this user/env/project
    }
    qc.clear();
    await supabase().auth.signOut();
    setPending([]);
  }, [ns, qc]);

  const value = useMemo<SessionState>(() => ({
    session, loading, recovery, setRecovery, userId, ns, signOut, month, setMonth, online,
    pendingDrafts, refreshDrafts, syncDrafts, toast, showToast, persistentCache,
  }), [session, loading, recovery, userId, ns, signOut, month, online, pendingDrafts, refreshDrafts, syncDrafts, toast, showToast, persistentCache]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
