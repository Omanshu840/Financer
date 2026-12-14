import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';
import { navigate, useRoute } from '../router';
import { useApp } from '../state';
import { config } from '../config/env';

export function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Callers often pass a new onClose each render; keep the latest in a ref so the
  // mount effect below runs exactly once (re-running it stole focus on every keystroke).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Captured during the first render — before autoFocus moves focus into the dialog.
  const returnFocusTo = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);

  useEffect(() => {
    const dialog = ref.current;
    // Respect an autoFocus field inside the dialog; otherwise focus the first form
    // field in the content (never the header's Close button), falling back to the dialog.
    if (dialog && !dialog.contains(document.activeElement)) {
      const first = bodyRef.current?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea');
      (first ?? dialog).focus();
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      returnFocusTo.current?.focus?.();
    };
  }, []);
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onCloseRef.current()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1} style={{ outline: 'none' }}>
        <div className="modal__grip" aria-hidden="true" />
        <div className="modal__head">
          <h2 className="modal__title">{title}</h2>
          <button className="icon-btn" onClick={() => onCloseRef.current()} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div ref={bodyRef}>{children}</div>
      </div>
    </div>
  );
}

const NAV = [
  { to: '/', icon: 'card', label: 'Home' },
  { to: '/transactions', icon: 'swap', label: 'Transactions' },
  { to: '/analytics', icon: 'pie', label: 'Analytics' },
  { to: '/friends', icon: 'users', label: 'Friends' },
  { to: '/more', icon: 'grid', label: 'More' },
];

export function BottomNav({ reviewCount }: { reviewCount: number }) {
  const { parts } = useRoute();
  const current = '/' + (parts[0] ?? '');
  const map: Record<string, string> = { '/budgets': '/more', '/accounts': '/more', '/integrations': '/more', '/settings': '/more', '/review': '/more', '/groups': '/friends', '/categories': '/analytics' };
  const active = map[current] ?? current;
  return (
    <nav className="nav" aria-label="Main">
      {NAV.map((n) => (
        <a key={n.to} href={`#${n.to}`} aria-current={active === n.to ? 'page' : undefined} aria-label={n.label + (n.to === '/more' && reviewCount ? `, ${reviewCount} to review` : '')}>
          <Icon name={n.icon} size={active === n.to ? 26 : 24} />
          {/* Review lives under More (and Home's bell); keep its count visible here. */}
          {n.to === '/more' && reviewCount > 0 && active !== n.to && <span className="count" aria-hidden="true">{reviewCount > 99 ? '99+' : reviewCount}</span>}
        </a>
      ))}
    </nav>
  );
}

export function EnvBadge() {
  if (!config || config.appEnv === 'production') return null;
  return <div className="env-badge" role="status">{config.appEnv.toUpperCase()}</div>;
}

export function Toast() {
  const { toast, showToast } = useApp();
  if (!toast) return null;
  return (
    <div className="toast" role="status" aria-live="polite">
      <span>{toast.message}</span>
      {toast.actionLabel && (
        <button onClick={() => { toast.onAction?.(); showToast({ message: 'Done', ms: 1200 }); }}>{toast.actionLabel}</button>
      )}
    </div>
  );
}

export function PageHead({ title, back, action }: { title: string; back?: string; action?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="row-flex">
        {back && <button className="icon-btn" onClick={() => (window.history.length > 1 ? window.history.back() : navigate(back))} aria-label="Back"><Icon name="back" /></button>}
        <h1 className="page-title">{title}</h1>
      </div>
      {action}
    </header>
  );
}

export function Empty({ icon = 'info', children }: { icon?: string; children: ReactNode }) {
  return <div className="empty"><Icon name={icon} size={32} /><div>{children}</div></div>;
}

export function Skeleton({ h = 64, n = 1 }: { h?: number; n?: number }) {
  return <div className="stack" aria-busy="true" aria-label="Loading">{Array.from({ length: n }, (_, i) => <div key={i} className="skeleton" style={{ height: h }} />)}</div>;
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  const offline = !navigator.onLine || /fetch|network/i.test(msg);
  return (
    <div className="banner banner--bad" role="alert">
      <Icon name="alert" />
      <div>{offline ? 'Backend unreachable. You may be offline, or the free-tier project may be paused. Captures sent now may not be recorded.' : msg}</div>
    </div>
  );
}
