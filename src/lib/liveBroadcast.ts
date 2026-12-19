import type { LiveSyncTopic } from '../server/realtime.ts';

const CHANNEL_NAME = 'dtb_live_sync_channel_v1';
const STORAGE_PING_KEY = 'dtb_live_sync_ping';

export interface LiveBroadcastPayload {
  topics: LiveSyncTopic[];
  source: 'admin' | 'staff' | 'store';
  ts: number;
  nonce: string;
}

const instanceId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

let sharedChannel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

export function broadcastLiveSync(
  topics: LiveSyncTopic[],
  source: 'admin' | 'staff' | 'store' = 'admin'
): void {
  if (typeof window === 'undefined' || topics.length === 0) return;
  const payload: LiveBroadcastPayload = {
    topics,
    source,
    ts: Date.now(),
    nonce: `${instanceId}_${Math.random().toString(36).slice(2, 7)}`,
  };

  // Notify same-tab listeners immediately
  try {
    window.dispatchEvent(new CustomEvent<LiveBroadcastPayload>('dtb:live-sync', { detail: payload }));
    if (topics.includes('products') || topics.includes('inventory')) {
      window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
      window.dispatchEvent(new CustomEvent('dtb:catalog-synced'));
    }
  } catch {
    // ignore
  }

  // Notify other open tabs on the same browser via BroadcastChannel + localStorage ping
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage(payload);
    } catch {
      // ignore
    }
  }
  try {
    localStorage.setItem(STORAGE_PING_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota
  }
}

export function subscribeLiveBroadcast(
  onPayload: (payload: LiveBroadcastPayload) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const seenNonces = new Set<string>();
  const deliver = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    const p = raw as Partial<LiveBroadcastPayload>;
    if (!Array.isArray(p.topics) || p.topics.length === 0) return;
    const nonce = String(p.nonce || `${p.ts || Date.now()}`);
    if (seenNonces.has(nonce)) return;
    seenNonces.add(nonce);
    if (seenNonces.size > 200) {
      const first = seenNonces.values().next().value;
      if (first) seenNonces.delete(first);
    }
    onPayload({
      topics: p.topics as LiveSyncTopic[],
      source: p.source === 'staff' || p.source === 'store' ? p.source : 'admin',
      ts: Number(p.ts || Date.now()),
      nonce,
    });
  };

  const onLocalEvent = (ev: Event) => {
    deliver((ev as CustomEvent<LiveBroadcastPayload>).detail);
  };
  window.addEventListener('dtb:live-sync', onLocalEvent);

  const ch = getChannel();
  const onChannelMsg = (ev: MessageEvent) => {
    deliver(ev.data);
  };
  if (ch) {
    ch.addEventListener('message', onChannelMsg);
  }

  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_PING_KEY && ev.newValue) {
      try {
        deliver(JSON.parse(ev.newValue));
      } catch {
        // ignore malformed storage payload
      }
      return;
    }
    if (
      ev.key === 'dtb_admin_stock_overrides' ||
      ev.key === 'dtb_local_stock_overrides' ||
      ev.key === 'dtb_admin_catalog_vault' ||
      ev.key === 'dtb_catalog_deleted'
    ) {
      deliver({
        topics: ['products', 'inventory'],
        source: 'admin',
        ts: Date.now(),
        nonce: `storage_${ev.key}_${Date.now()}`,
      });
    } else if (ev.key === 'dtb_admin_settings_vault') {
      deliver({
        topics: ['settings', 'payments'],
        source: 'admin',
        ts: Date.now(),
        nonce: `storage_${ev.key}_${Date.now()}`,
      });
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    window.removeEventListener('dtb:live-sync', onLocalEvent);
    if (ch) ch.removeEventListener('message', onChannelMsg);
    window.removeEventListener('storage', onStorage);
  };
}
