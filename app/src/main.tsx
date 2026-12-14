import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import './styles/global.css';
import { config, configErrors } from './config/env';

const root = createRoot(document.getElementById('root')!);

if (!config) {
  // Fail closed: never render the app (or create a client) with invalid configuration.
  root.render(
    <div style={{ padding: 24, fontFamily: 'system-ui' }} role="alert">
      <h1>Configuration error</h1>
      <p>The app was built with invalid configuration and will not start.</p>
      <ul>{configErrors.map((e) => <li key={e}>{e}</li>)}</ul>
    </div>,
  );
} else {
  Promise.all([import('./state'), import('./App')]).then(([{ AppProvider, queryClient }, { App }]) => {
    root.render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <AppProvider>
            <App />
          </AppProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
  });

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // Scope restricted to the app base path (never root-wide on a project site).
    navigator.serviceWorker.register(`${config.basePath}sw.js`, { scope: config.basePath }).then((reg) => {
      const announce = (w: ServiceWorker | null) => w && navigator.serviceWorker.controller && window.dispatchEvent(new CustomEvent('ft-sw-update', { detail: w }));
      announce(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => w.state === 'installed' && announce(w));
      });
      setInterval(() => reg.update().catch(() => undefined), 60 * 60 * 1000);
    }).catch(() => undefined);
  }
}
