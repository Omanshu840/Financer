import { useEffect, useState } from 'react';

/** Hash routes: #/, #/transactions, #/transactions/:id, #/review, ... */
export function parseHash(hash: string): { path: string; parts: string[]; query: URLSearchParams } {
  const raw = hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  const clean = '/' + (path ?? '').replace(/^\/+|\/+$/g, '');
  return { path: clean, parts: clean.split('/').filter(Boolean), query: new URLSearchParams(qs ?? '') };
}

export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parseHash(hash);
}

export function navigate(to: string, replace = false) {
  const target = '#' + (to.startsWith('/') ? to : '/' + to);
  if (replace) window.history.replaceState(null, '', target);
  else window.location.hash = target;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
  window.scrollTo({ top: 0 });
}

export function back(fallback = '/') {
  if (window.history.length > 1) window.history.back();
  else navigate(fallback);
}
