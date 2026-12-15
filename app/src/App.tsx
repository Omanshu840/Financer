import { useEffect, useState } from 'react';
import { useRoute } from './router';
import { useApp } from './state';
import { BottomNav, EnvBadge, Toast } from './components/ui';
import { hasUnsavedChanges } from './dirty';
import { useMonthSummary } from './services/queries';
import { Login, SetNewPassword } from './features/Login';
import { Home } from './features/Home';
import { Categories } from './features/Analytics';
import { Transactions } from './features/Transactions';
import { TransactionDetail } from './features/TransactionDetail';
import { Review } from './features/Review';
import { Accounts, Budgets, More } from './features/Manage';
import { Integrations } from './features/Integrations';
import { Settings } from './features/Settings';
import { FriendDetail, Friends } from './features/Friends';
import { GroupDetail, Groups } from './features/Groups';

function useServiceWorkerUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  useEffect(() => {
    const on = (e: Event) => setWaiting((e as CustomEvent<ServiceWorker>).detail);
    window.addEventListener('ft-sw-update', on);
    return () => window.removeEventListener('ft-sw-update', on);
  }, []);
  const apply = () => {
    if (!waiting) return;
    if (hasUnsavedChanges() && !window.confirm('You have an unsaved entry. Update now and lose it?')) return;
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    waiting.postMessage('SKIP_WAITING');
  };
  return { available: !!waiting, apply };
}

function Shell() {
  const { parts, query } = useRoute();
  const { month, online } = useApp();
  const reviews = useMonthSummary(month).data?.open_reviews ?? 0;
  const update = useServiceWorkerUpdate();
  const [a, b] = parts;

  let page;
  switch (a) {
    case undefined: page = <Home />; break;
    case 'transactions': page = b ? <TransactionDetail id={b} key={b} /> : <Transactions query={query} key={query.toString()} />; break;
    case 'analytics': page = <Home />; break; // merged into Home
    case 'categories': page = <Categories query={query} />; break;
    case 'review': page = <Review />; break;
    case 'budgets': page = <Budgets />; break;
    case 'accounts': page = <Accounts />; break;
    case 'integrations': page = <Integrations />; break;
    case 'settings': page = <Settings />; break;
    case 'more': page = <More />; break;
    case 'friends': page = b ? <FriendDetail id={b} key={b} /> : <Friends />; break;
    case 'groups': page = b ? <GroupDetail id={b} key={b} /> : <Groups />; break;
    default: page = <Home />;
  }

  return (
    <div className="app">
      {!online && <div className="status-strip status-strip--offline" role="status">Offline — showing cached data; new entries are saved as drafts.</div>}
      {update.available && (
        <div className="status-strip status-strip--update" role="status">
          A new version is available. <button onClick={update.apply}>Update</button>
        </div>
      )}
      <main id="main">{page}</main>
      <BottomNav reviewCount={reviews} />
      <Toast />
    </div>
  );
}

export function App() {
  const { session, loading, recovery } = useApp();
  return (
    <>
      <EnvBadge />
      {loading ? <div className="app" aria-busy="true" /> : recovery && session ? <div className="app"><SetNewPassword /><Toast /></div>
        : session ? <Shell /> : <div className="app"><Login /></div>}
    </>
  );
}
