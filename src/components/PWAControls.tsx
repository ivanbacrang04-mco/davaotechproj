import { useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Download,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import {
  useOnlineStatus,
  usePushNotifications,
  usePWAInstall,
  type PushAudience,
} from '../lib/pwa.ts';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2.5 px-3.5 py-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs font-medium backdrop-blur-md shadow-lg"
    >
      <WifiOff className="w-3 h-3 text-amber-400 shrink-0" />
      <span>Offline mode — viewing cached store data</span>
    </div>
  );
}

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { canInstall, showIOSGuide, setShowIOSGuide, promptInstall } = usePWAInstall();

  if (!canInstall) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => void promptInstall()}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#0088FF]/45 bg-[#0088FF]/10 text-xs font-semibold text-white hover:bg-[#0088FF]/20 transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-2.5 h-2.5 text-[#0088FF]" />
        {compact ? (
          <>
            <span className="sm:hidden text-[11px]">Install</span>
            <span className="hidden sm:inline">Install App</span>
          </>
        ) : (
          <span>Install App</span>
        )}
      </button>

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-[#12161E] border border-white/15 rounded-xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-3 h-3 text-[#0088FF]" />
                <h3 className="font-display text-base font-bold text-white">
                  Install DAVAO TECH BARGAIN
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Close install instructions"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-white/10 text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Install this app on your iPhone or iPad for full-screen access and instant notifications:
            </p>
            <ol className="text-xs text-slate-200 space-y-2.5 bg-[#090B0F] border border-white/10 rounded-lg p-3.5">
              <li className="flex items-center gap-2">
                <span className="font-mono text-[#0088FF] font-bold">1.</span>
                <span>
                  Tap the <Share className="w-2.5 h-2.5 inline text-[#0088FF] mx-0.5" />{' '}
                  <strong>Share</strong> button in Safari.
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="font-mono text-[#0088FF] font-bold">2.</span>
                <span>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </span>
              </li>
              <li className="flex items-center gap-2">
                <span className="font-mono text-[#0088FF] font-bold">3.</span>
                <span>
                  Tap <strong>Add</strong> in the top-right corner.
                </span>
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full py-2.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function PushNotificationControl({
  audience,
  orderNumber,
  variant = 'header',
}: {
  audience: PushAudience;
  orderNumber?: string;
  variant?: 'header' | 'banner' | 'menu-item' | 'panel';
}) {
  const {
    supported,
    permission,
    subscribed,
    loading,
    error,
    statusMessage,
    subscribe,
    unsubscribe,
    sendTestPush,
  } = usePushNotifications(audience, orderNumber);

  const [menuOpen, setMenuOpen] = useState(false);

  if (variant === 'panel') {
    return (
      <div className="rounded-lg border border-[#0088FF]/25 bg-[#07090E]/85 p-3 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            {subscribed ? (
              <BellRing className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <Bell className="w-3 h-3 text-[#0088FF] shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">Push Notification</p>
              <p className="text-[11px] text-slate-400 leading-snug">
                {!supported
                  ? 'Automatic push notifications require a supported HTTPS browser.'
                  : subscribed
                  ? 'Automatic push notifications are active on this device.'
                  : 'Receive automatic real-time alerts even when this tab is closed.'}
              </p>
            </div>
          </div>
        </div>

        {error && <p className="text-[11px] text-red-400 leading-snug">{error}</p>}
        {statusMessage && !error && (
          <p className="text-[11px] text-emerald-400 leading-snug inline-flex items-center gap-1">
            <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
            {statusMessage}
          </p>
        )}

        {supported && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {subscribed ? (
              <>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void sendTestPush()}
                  className="px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#12161E] text-[11px] font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
                >
                  Send Test
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void unsubscribe()}
                  className="px-2.5 py-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-[11px] font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <BellOff className="w-2.5 h-2.5" />
                  Turn Off
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={loading || permission === 'denied'}
                onClick={() => void subscribe()}
                className="w-full py-2 px-3 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                <Bell className="w-3 h-3" />
                {loading ? 'Enabling...' : 'Enable Push Notification'}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (!supported) return null;

  if (variant === 'banner') {
    return (
      <div className="bg-[#0B1220] border border-[#0088FF]/35 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            {subscribed ? (
              <BellRing className="w-3 h-3 text-emerald-400 shrink-0" />
            ) : (
              <Bell className="w-3 h-3 text-[#0088FF] shrink-0" />
            )}
            <span>
              {subscribed
                ? 'Push Notification Active'
                : orderNumber
                ? `Push Notification for Order ${orderNumber}`
                : 'Push Notification'}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            {subscribed
              ? 'You will receive automatic real-time alerts when payment, packing, pickup, or shipping updates occur.'
              : 'Receive automatic browser or home-screen alerts even when this tab is closed.'}
          </p>
          {error && <p className="text-xs text-red-400 pt-0.5">{error}</p>}
          {statusMessage && !error && (
            <p className="text-xs text-emerald-400 pt-0.5 inline-flex items-center gap-1">
              <CheckCircle2 className="w-2.5 h-2.5" />
              {statusMessage}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {subscribed ? (
            <>
              <button
                type="button"
                disabled={loading}
                onClick={() => void sendTestPush()}
                className="px-3 py-2 rounded-lg border border-white/15 bg-[#12161E] text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
              >
                Send Test Alert
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void unsubscribe()}
                className="px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <BellOff className="w-2.5 h-2.5" />
                Turn Off
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={loading || permission === 'denied'}
              onClick={() => void subscribe()}
              className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <Bell className="w-2.5 h-2.5" />
              {loading ? 'Enabling...' : 'Enable Push Notification'}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (variant === 'menu-item') {
    return (
      <button
        type="button"
        disabled={loading}
        onClick={() => void (subscribed ? unsubscribe() : subscribe())}
        className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium text-slate-200 hover:bg-white/5"
      >
        <span className="inline-flex items-center gap-2">
          {subscribed ? (
            <BellRing className="w-3 h-3 text-emerald-400" />
          ) : (
            <Bell className="w-3 h-3 text-[#0088FF]" />
          )}
          {subscribed ? 'Push Notification: On' : 'Enable Push Notification'}
        </span>
        <span className="text-[11px] font-mono text-slate-400">
          {loading ? '...' : subscribed ? 'Turn Off' : 'Enable'}
        </span>
      </button>
    );
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={async () => {
          if (!subscribed) {
            const ok = await subscribe();
            if (!ok) setMenuOpen(true);
          } else {
            setMenuOpen((v) => !v);
          }
        }}
        disabled={loading}
        title={subscribed ? 'Push notification active' : 'Enable Push Notification'}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
          subscribed
            ? 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
            : 'border border-white/15 bg-[#12161E] text-slate-200 hover:text-white hover:border-[#0088FF]/50'
        }`}
      >
        {subscribed ? (
          <BellRing className="w-3 h-3 text-emerald-400 shrink-0" />
        ) : (
          <Bell className="w-3 h-3 text-[#0088FF] shrink-0" />
        )}
        <span className="sm:hidden">
          {loading ? 'Saving...' : subscribed ? 'Alerts On' : 'Alerts'}
        </span>
        <span className="hidden sm:inline">
          {loading ? 'Updating...' : subscribed ? 'Alerts On' : 'Enable Alerts'}
        </span>
      </button>

      {menuOpen && (
        <div className="absolute right-0 mt-2 w-64 bg-[#0F131C] border border-white/15 rounded-xl shadow-2xl p-3.5 z-50 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">Push Notifications</span>
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              aria-label="Close notification menu"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/10 text-[11px] text-slate-300 hover:text-white hover:bg-white/5"
            >
              <X className="w-2.5 h-2.5" />
              <span>Close</span>
            </button>
          </div>
          {error && <p className="text-[11px] text-red-400 leading-snug">{error}</p>}
          {statusMessage && !error && (
            <p className="text-[11px] text-emerald-400 leading-snug">{statusMessage}</p>
          )}
          {subscribed && (
            <div className="flex flex-col gap-1.5 pt-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => void sendTestPush()}
                className="w-full py-1.5 px-2.5 rounded-lg bg-[#0088FF]/15 border border-[#0088FF]/40 text-xs font-medium text-white hover:bg-[#0088FF]/25 text-left"
              >
                Send Test Notification
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={async () => {
                  await unsubscribe();
                  setMenuOpen(false);
                }}
                className="w-full py-1.5 px-2.5 rounded-lg bg-red-500/10 border border-red-500/25 text-xs font-medium text-red-300 hover:bg-red-500/20 text-left"
              >
                Disable Push Notifications
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
