import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './api.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type PushAudience = 'customer' | 'admin' | 'staff';

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((window.navigator as unknown as { standalone?: boolean }).standalone)
    );
  });
  const [isIOS, setIsIOS] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    const ua = window.navigator.userAgent;
    const iosDevice =
      /iPad|iPhone|iPod/.test(ua) ||
      (ua.includes('Mac') && 'ontouchend' in document);
    setIsIOS(iosDevice && !isInstalled);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setIsInstalled(true);
      setShowIOSGuide(false);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, [isInstalled]);

  const promptInstall = useCallback(async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
        setIsInstalled(true);
      }
      return outcome === 'accepted';
    }
    if (isIOS) {
      setShowIOSGuide(true);
    }
    return false;
  }, [deferredPrompt, isIOS]);

  return {
    canInstall: !isInstalled && (Boolean(deferredPrompt) || isIOS),
    isInstalled,
    isIOS,
    showIOSGuide,
    setShowIOSGuide,
    promptInstall,
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getReadyRegistration(timeoutMs = 5000): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;

    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    return null;
  }
}

export function usePushNotifications(audience: PushAudience, orderNumber?: string) {
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  const [permission, setPermission] = useState<NotificationPermission>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );
  const [subscribed, setSubscribed] = useState(false);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  const syncSubscriptionState = useCallback(async () => {
    if (!supported) return;
    setPermission(Notification.permission);
    const reg = await getReadyRegistration(2500);
    if (!reg) return;
    try {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        setSubscribed(true);
        setEndpoint(sub.endpoint);
        if (orderNumber) {
          await apiFetch('/api/push/subscribe', {
            method: 'POST',
            body: JSON.stringify({
              subscription: sub.toJSON(),
              audience,
              orderNumber,
            }),
          }).catch(() => undefined);
        }
      } else {
        setSubscribed(false);
        setEndpoint(null);
      }
    } catch {
      // Ignore silent background check error
    }
  }, [audience, orderNumber, supported]);

  useEffect(() => {
    void syncSubscriptionState();
  }, [syncSubscriptionState]);

  const subscribe = useCallback(async () => {
    if (!supported) {
      setError('Web Push notifications are not supported in this browser.');
      return false;
    }
    setLoading(true);
    setError('');
    setStatusMessage('');

    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setError('Notification permission was denied. Enable notifications in browser site settings.');
        return false;
      }

      const reg = await getReadyRegistration(6000);
      if (!reg) {
        setError('Service worker is still initializing. Reload the page and try again.');
        return false;
      }

      const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      await apiFetch('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          subscription: sub.toJSON(),
          audience,
          orderNumber: orderNumber || '',
        }),
      });

      setSubscribed(true);
      setEndpoint(sub.endpoint);
      setStatusMessage(
        orderNumber
          ? `Alerts active for order ${orderNumber}.`
          : 'Push notifications enabled on this device.'
      );
      return true;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to enable push notifications.');
      return false;
    } finally {
      setLoading(false);
    }
  }, [audience, orderNumber, supported]);

  const unsubscribe = useCallback(async () => {
    if (!supported) return;
    setLoading(true);
    setError('');
    setStatusMessage('');

    try {
      const reg = await getReadyRegistration(4000);
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      const targetEndpoint = sub?.endpoint || endpoint;
      if (sub) {
        await sub.unsubscribe();
      }
      if (targetEndpoint) {
        await apiFetch('/api/push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint: targetEndpoint }),
        }).catch(() => undefined);
      }
      setSubscribed(false);
      setEndpoint(null);
      setStatusMessage('Push notifications turned off.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to disable push notifications.');
    } finally {
      setLoading(false);
    }
  }, [endpoint, supported]);

  const sendTestPush = useCallback(async () => {
    if (!endpoint) return;
    setLoading(true);
    setError('');
    setStatusMessage('');
    try {
      await apiFetch('/api/push/test', {
        method: 'POST',
        body: JSON.stringify({ endpoint, audience }),
      });
      setStatusMessage('Test push notification sent to this device.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send test alert.');
    } finally {
      setLoading(false);
    }
  }, [audience, endpoint]);

  return {
    supported,
    permission,
    subscribed,
    loading,
    error,
    statusMessage,
    subscribe,
    unsubscribe,
    sendTestPush,
  };
}
