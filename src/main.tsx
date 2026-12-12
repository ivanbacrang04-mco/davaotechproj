import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Tier 1 Google Maps Platform quota & auth failure protection (must register before Maps JS loads)
(window as unknown as {gm_authFailure?: () => void}).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  const message = args.map((item) => String(item)).join(' ');
  if (message.includes('OverQuotaMapError') || message.includes('QuotaExceededError')) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
  originalConsoleError.apply(console, args);
};

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    // Clean up any stale dev-sw.js registrations to stop 429 update loops
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        for (const reg of registrations) {
          const activeUrl = reg.active?.scriptURL || '';
          const waitingUrl = reg.waiting?.scriptURL || '';
          const installingUrl = reg.installing?.scriptURL || '';
          if (
            activeUrl.includes('dev-sw.js') ||
            waitingUrl.includes('dev-sw.js') ||
            installingUrl.includes('dev-sw.js')
          ) {
            void reg.unregister();
          }
        }
      })
      .catch(() => {});
  } else {
    registerSW({
      immediate: true,
      onRegisterError(error) {
        console.warn('PWA service worker registration notice:', error);
      },
    });
  }
}

createRoot(document.getElementById('root')!).render(<App />);

