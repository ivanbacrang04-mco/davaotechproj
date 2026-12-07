import * as webpush from 'web-push';
import { db } from './db.ts';

export type PushAudience = 'customer' | 'admin' | 'staff';

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

interface PushSubscriptionRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  audience: PushAudience;
  user_id: number | null;
  order_number: string;
}

let cachedVapid: VapidKeyPair | null = null;

function ensureVapidKeys(): VapidKeyPair {
  if (cachedVapid) return cachedVapid;

  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    cachedVapid = { publicKey: envPublic, privateKey: envPrivate };
  } else {
    const pubRow = db
      .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'vapid_public_key'")
      .get() as { setting_value?: string } | undefined;
    const privRow = db
      .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'vapid_private_key'")
      .get() as { setting_value?: string } | undefined;

    if (pubRow?.setting_value && privRow?.setting_value) {
      cachedVapid = {
        publicKey: pubRow.setting_value,
        privateKey: privRow.setting_value,
      };
    } else {
      const generated = webpush.generateVAPIDKeys();
      const upsert = db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET
           setting_value = excluded.setting_value,
           updated_at = datetime('now')`
      );
      db.transaction(() => {
        upsert.run('vapid_public_key', generated.publicKey);
        upsert.run('vapid_private_key', generated.privateKey);
      })();
      cachedVapid = generated;
    }
  }

  const subject =
    process.env.VAPID_SUBJECT?.trim() || 'mailto:support@davaotechbargain.local';
  webpush.setVapidDetails(subject, cachedVapid.publicKey, cachedVapid.privateKey);
  return cachedVapid;
}

export function getVapidPublicKey(): string {
  return ensureVapidKeys().publicKey;
}

export function upsertPushSubscription(params: {
  endpoint: string;
  p256dh: string;
  auth: string;
  audience: PushAudience;
  userId?: number | null;
  orderNumber?: string;
  userAgent?: string;
}): void {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, audience, user_id, order_number, user_agent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       audience = excluded.audience,
       user_id = COALESCE(excluded.user_id, push_subscriptions.user_id),
       order_number = CASE
         WHEN excluded.order_number != '' THEN excluded.order_number
         ELSE push_subscriptions.order_number
       END,
       user_agent = excluded.user_agent,
       updated_at = datetime('now')`
  ).run(
    params.endpoint,
    params.p256dh,
    params.auth,
    params.audience,
    params.userId ?? null,
    (params.orderNumber || '').trim().toUpperCase(),
    (params.userAgent || '').slice(0, 240)
  );
}

export function removePushSubscription(endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

export function getPushStats(): {
  customer: number;
  admin: number;
  staff: number;
  total: number;
} {
  const rows = db
    .prepare('SELECT audience, COUNT(*) as c FROM push_subscriptions GROUP BY audience')
    .all() as { audience: PushAudience; c: number }[];
  const counts = { customer: 0, admin: 0, staff: 0, total: 0 };
  for (const r of rows) {
    if (r.audience === 'customer') counts.customer = Number(r.c);
    if (r.audience === 'admin') counts.admin = Number(r.c);
    if (r.audience === 'staff') counts.staff = Number(r.c);
    counts.total += Number(r.c);
  }
  return counts;
}

async function deliverToRows(
  rows: PushSubscriptionRow[],
  payload: {
    title: string;
    body: string;
    url: string;
    tag: string;
    icon?: string;
  }
): Promise<{ sent: number; failed: number }> {
  if (rows.length === 0) return { sent: 0, failed: 0 };
  ensureVapidKeys();

  const uniqueRows = new Map<string, PushSubscriptionRow>();
  for (const r of rows) uniqueRows.set(r.endpoint, r);

  const encoded = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || '/',
    tag: payload.tag || 'dtb-notification',
    icon: payload.icon || '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
  });

  let sent = 0;
  let failed = 0;

  await Promise.all(
    Array.from(uniqueRows.values()).map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          encoded,
          { TTL: 60 * 60 * 12 }
        );
        sent += 1;
      } catch (err: unknown) {
        failed += 1;
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          try {
            removePushSubscription(sub.endpoint);
          } catch {
            // ignore cleanup errors
          }
        }
      }
    })
  );

  return { sent, failed };
}

export async function sendPushNotification(options: {
  audience: PushAudience | PushAudience[];
  userId?: number | null;
  orderNumber?: string | null;
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<{ sent: number; failed: number }> {
  try {
    const audiences = Array.isArray(options.audience) ? options.audience : [options.audience];
    const rows: PushSubscriptionRow[] = [];

    for (const aud of audiences) {
      if (aud === 'customer' && (options.userId || options.orderNumber)) {
        const ord = (options.orderNumber || '').trim().toUpperCase();
        if (options.userId && ord) {
          rows.push(
            ...(db
              .prepare(
                "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND (user_id = ? OR UPPER(order_number) = ?)"
              )
              .all(options.userId, ord) as PushSubscriptionRow[])
          );
        } else if (options.userId) {
          rows.push(
            ...(db
              .prepare(
                "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND user_id = ?"
              )
              .all(options.userId) as PushSubscriptionRow[])
          );
        } else if (ord) {
          rows.push(
            ...(db
              .prepare(
                "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND UPPER(order_number) = ?"
              )
              .all(ord) as PushSubscriptionRow[])
          );
        }
      } else {
        rows.push(
          ...(db
            .prepare(
              'SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = ?'
            )
            .all(aud) as PushSubscriptionRow[])
        );
      }
    }

    return await deliverToRows(rows, {
      title: options.title,
      body: options.body,
      url: options.url || '/',
      tag: options.tag || 'dtb-update',
    });
  } catch {
    return { sent: 0, failed: 0 };
  }
}

export async function sendPushTestToEndpoint(
  endpoint: string,
  audienceLabel: PushAudience
): Promise<{ sent: number; failed: number }> {
  const row = db
    .prepare(
      'SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE endpoint = ?'
    )
    .get(endpoint) as PushSubscriptionRow | undefined;

  if (!row) return { sent: 0, failed: 0 };

  const targetUrl =
    audienceLabel === 'admin'
      ? '/admin'
      : audienceLabel === 'staff'
      ? '/staff'
      : '/track';

  return deliverToRows([row], {
    title: 'DAVAO TECH BARGAIN Alerts Active',
    body:
      audienceLabel === 'admin'
        ? 'Admin real-time push alerts are active on this device.'
        : audienceLabel === 'staff'
        ? 'Staff operations push alerts are active on this device.'
        : 'You will now receive real-time order & store updates here.',
    url: targetUrl,
    tag: `dtb-test-${audienceLabel}`,
  });
}
