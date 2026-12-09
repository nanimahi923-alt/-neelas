import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  // Recover gracefully once if a stale cached index.html references an outdated lazy chunk after Publish
  window.addEventListener('vite:preloadError', () => {
    try {
      const key = 'neelas_chunk_reload_at';
      const last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last > 15000) {
        sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });

  if ('serviceWorker' in navigator) {
    const isDevRuntime =
      import.meta.env.DEV || window.location.hostname.startsWith('ais-dev-');
    if (isDevRuntime) {
      // Unregister any stale dev-sw.js left over in browser so ais-dev always loads fresh modules
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
    } else {
      registerSW({ immediate: true });
    }
  }
}

createRoot(document.getElementById('root')!).render(<App />);
