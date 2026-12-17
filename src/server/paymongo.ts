import crypto from 'node:crypto';
import { db } from './db.ts';
import { getSandboxWebhookSecret, signPayMongoStyleWebhook } from './security.ts';
import { sendPushNotification } from './push.ts';
import type { PaymentMethod } from '../shared/types.ts';

const PAYMONGO_API_BASE = 'https://api.paymongo.com/v1';

export function isPayMongoConfigured(): boolean {
  return Boolean(process.env.PAYMONGO_SECRET_KEY && process.env.PAYMONGO_SECRET_KEY.trim().length > 10);
}

function getPayMongoAuthHeader(): string {
  const secret = process.env.PAYMONGO_SECRET_KEY?.trim() || '';
  return 'Basic ' + Buffer.from(`${secret}:`).toString('base64');
}

function mapMethodToPayMongoType(method: PaymentMethod): string[] {
  switch (method) {
    case 'GCash':
      return ['gcash'];
    case 'Maya':
      return ['paymaya'];
    case 'Credit Card':
    case 'Debit Card':
      return ['card'];
    case 'QR Ph':
      return ['qrph'];
    default:
      return ['gcash', 'paymaya', 'card', 'qrph'];
  }
}

export interface CheckoutSessionResult {
  checkoutSessionId: string;
  checkoutUrl: string;
  isSimulated: boolean;
}

export async function createPayMongoCheckoutSession(params: {
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  paymentMethod: PaymentMethod;
  lineItems: { name: string; amountCentavos: number; quantity: number }[];
  totalCentavos: number;
  appBaseUrl: string;
}): Promise<CheckoutSessionResult> {
  if (isPayMongoConfigured()) {
    const response = await fetch(`${PAYMONGO_API_BASE}/checkout_sessions`, {
      method: 'POST',
      headers: {
        Authorization: getPayMongoAuthHeader(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        data: {
          attributes: {
            billing: {
              name: params.customerName,
              email: params.customerEmail,
              phone: params.customerPhone,
            },
            send_email_receipt: true,
            show_description: true,
            show_line_items: true,
            description: `DAVAO TECH BARGAIN Order ${params.orderNumber}`,
            reference_number: params.orderNumber,
            payment_method_types: mapMethodToPayMongoType(params.paymentMethod),
            line_items: params.lineItems.map((item) => ({
              currency: 'PHP',
              amount: item.amountCentavos,
              name: item.name,
              quantity: item.quantity,
            })),
            success_url: `${params.appBaseUrl}/order-confirmation/${encodeURIComponent(params.orderNumber)}?status=returned`,
            cancel_url: `${params.appBaseUrl}/order-confirmation/${encodeURIComponent(params.orderNumber)}?status=cancelled`,
            metadata: {
              order_number: params.orderNumber,
              preferred_method: params.paymentMethod,
            },
          },
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error('PayMongo checkout session error:', response.status, errText);
      throw new Error('Failed to create PayMongo checkout session.');
    }

    const payload = (await response.json()) as {
      data: { id: string; attributes: { checkout_url: string } };
    };
    return {
      checkoutSessionId: payload.data.id,
      checkoutUrl: payload.data.attributes.checkout_url,
      isSimulated: false,
    };
  }

  // Sandbox simulation mode when PAYMONGO_SECRET_KEY is not yet provided
  const sessionId = `cs_sim_${crypto.randomBytes(8).toString('hex')}`;
  return {
    checkoutSessionId: sessionId,
    checkoutUrl: `/paymongo-sandbox/${encodeURIComponent(sessionId)}`,
    isSimulated: true,
  };
}

export async function verifyCheckoutSessionWithProvider(
  checkoutSessionId: string
): Promise<{
  providerStatus: 'paid' | 'pending' | 'failed' | 'cancelled';
  paymentIntentId?: string;
  amountCentavos?: number;
  isSimulated: boolean;
}> {
  if (checkoutSessionId.startsWith('cs_sim_') || !isPayMongoConfigured()) {
    const payment = db
      .prepare('SELECT status, payment_intent_id, amount_centavos FROM payments WHERE checkout_session_id = ?')
      .get(checkoutSessionId) as
      | { status: string; payment_intent_id: string | null; amount_centavos: number }
      | undefined;

    if (!payment) {
      return { providerStatus: 'failed', isSimulated: true };
    }
    const mapped =
      payment.status === 'Paid'
        ? 'paid'
        : payment.status === 'Failed'
        ? 'failed'
        : payment.status === 'Cancelled'
        ? 'cancelled'
        : 'pending';
    return {
      providerStatus: mapped,
      paymentIntentId: payment.payment_intent_id || undefined,
      amountCentavos: payment.amount_centavos,
      isSimulated: true,
    };
  }

  const response = await fetch(`${PAYMONGO_API_BASE}/checkout_sessions/${encodeURIComponent(checkoutSessionId)}`, {
    method: 'GET',
    headers: {
      Authorization: getPayMongoAuthHeader(),
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error('Unable to verify PayMongo checkout session status.');
  }

  const payload = (await response.json()) as {
    data: {
      attributes: {
        payment_intent?: { id: string; attributes?: { status: string; amount: number } };
        payments?: { attributes?: { status: string; amount: number } }[];
      };
    };
  };

  const paymentsList = payload.data.attributes.payments || [];
  const pi = payload.data.attributes.payment_intent;
  const paidPayment = paymentsList.find((p) => p.attributes?.status === 'paid');
  const failedPayment = paymentsList.find((p) => p.attributes?.status === 'failed');

  if (paidPayment || pi?.attributes?.status === 'succeeded') {
    return {
      providerStatus: 'paid',
      paymentIntentId: pi?.id,
      amountCentavos: paidPayment?.attributes?.amount ?? pi?.attributes?.amount,
      isSimulated: false,
    };
  }
  if (failedPayment) {
    return { providerStatus: 'failed', paymentIntentId: pi?.id, isSimulated: false };
  }
  return { providerStatus: 'pending', paymentIntentId: pi?.id, isSimulated: false };
}

export async function processPayMongoRefund(params: {
  paymentId: string | null;
  amountCentavos: number;
  reason: string;
  isSimulated: boolean;
}): Promise<{ refundRef: string; status: 'Succeeded' | 'Pending' | 'Failed'; isSimulated: boolean }> {
  if (!params.isSimulated && isPayMongoConfigured() && params.paymentId) {
    const response = await fetch(`${PAYMONGO_API_BASE}/refunds`, {
      method: 'POST',
      headers: {
        Authorization: getPayMongoAuthHeader(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        data: {
          attributes: {
            amount: params.amountCentavos,
            payment_id: params.paymentId,
            reason: 'requested_by_customer',
            notes: params.reason,
          },
        },
      }),
    });
    if (!response.ok) {
      const err = await response.text();
      console.error('PayMongo refund error:', err);
      throw new Error('PayMongo rejected the refund request.');
    }
    const json = (await response.json()) as { data: { id: string; attributes: { status: string } } };
    return {
      refundRef: json.data.id,
      status: json.data.attributes.status === 'succeeded' ? 'Succeeded' : 'Pending',
      isSimulated: false,
    };
  }

  return {
    refundRef: `rfnd_sim_${crypto.randomBytes(6).toString('hex')}`,
    status: 'Succeeded',
    isSimulated: true,
  };
}

/**
 * Applies a verified payment state transition atomically:
 * - Validates amount & order reference
 * - Ensures idempotency
 * - Deducts stock & logs inventory_logs on first transition to Paid
 * - Dispatches notifications to customer & admin
 */
export function applyVerifiedPaymentOutcome(params: {
  checkoutSessionId?: string;
  orderNumber?: string;
  outcome: 'paid' | 'failed' | 'cancelled';
  reportedAmountCentavos?: number;
  paymentIntentId?: string;
  eventId?: string;
  rawMetadata?: Record<string, unknown>;
}): { ok: boolean; message: string; orderNumber?: string } {
  const tx = db.transaction(() => {
    // 1. Idempotency check if eventId supplied
    if (params.eventId) {
      const existingEvent = db
        .prepare('SELECT id, processed FROM payment_webhook_events WHERE event_id = ?')
        .get(params.eventId) as { id: number; processed: number } | undefined;
      if (existingEvent && existingEvent.processed === 1) {
        return {
          result: { ok: true, message: 'Event already processed (idempotent).' },
          pendingPushEvents: [] as Parameters<typeof sendPushNotification>[0][],
        };
      }
    }

    // 2. Locate payment + order
    const payment = params.checkoutSessionId
      ? (db
          .prepare(
            `SELECT p.*, o.order_number, o.user_id, o.total_centavos, o.customer_name, o.order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE p.checkout_session_id = ?`
          )
          .get(params.checkoutSessionId) as
          | {
              id: number;
              order_id: number;
              order_number: string;
              user_id: number | null;
              total_centavos: number;
              amount_centavos: number;
              status: string;
              order_status: string;
              customer_name: string;
              payment_method: string;
              is_simulated: number;
              raw_metadata_json?: string;
            }
          | undefined)
      : (db
          .prepare(
            `SELECT p.*, o.order_number, o.user_id, o.total_centavos, o.customer_name, o.order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE o.order_number = ?`
          )
          .get(params.orderNumber || '') as
          | {
              id: number;
              order_id: number;
              order_number: string;
              user_id: number | null;
              total_centavos: number;
              amount_centavos: number;
              status: string;
              order_status: string;
              customer_name: string;
              payment_method: string;
              is_simulated: number;
              raw_metadata_json?: string;
            }
          | undefined);

    if (!payment) {
      return {
        result: { ok: false, message: 'Referenced payment/order record not found.' },
        pendingPushEvents: [] as Parameters<typeof sendPushNotification>[0][],
      };
    }

    // 3. Validate payment amount matches order total
    if (
      typeof params.reportedAmountCentavos === 'number' &&
      params.reportedAmountCentavos !== payment.total_centavos
    ) {
      return {
        result: {
          ok: false,
          message: `Amount mismatch: expected ${payment.total_centavos}, got ${params.reportedAmountCentavos}.`,
        },
        pendingPushEvents: [] as Parameters<typeof sendPushNotification>[0][],
      };
    }

    if (payment.status === 'Paid' && params.outcome === 'paid') {
      return {
        result: { ok: true, message: 'Payment already verified as Paid.', orderNumber: payment.order_number },
        pendingPushEvents: [] as Parameters<typeof sendPushNotification>[0][],
      };
    }

    const now = new Date().toISOString();
    const pendingPushEvents: Parameters<typeof sendPushNotification>[0][] = [];

    if (params.outcome === 'paid') {
      // Deduct inventory atomically and prevent negative stock (skip if already deducted at checkout e.g. COD/Cash)
      const alreadyDeducted = Boolean(
        db
          .prepare('SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1')
          .get(payment.order_id)
      );

      if (!alreadyDeducted) {
        const items = db
          .prepare('SELECT product_id, product_name, quantity FROM order_items WHERE order_id = ?')
          .all(payment.order_id) as { product_id: number; product_name: string; quantity: number }[];

        for (const item of items) {
          const inv = db
            .prepare('SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?')
            .get(item.product_id) as { stock_qty: number; low_stock_threshold: number } | undefined;
          if (!inv || inv.stock_qty < item.quantity) {
            throw new Error(`Insufficient inventory for ${item.product_name} during payment capture.`);
          }
          const newStock = inv.stock_qty - item.quantity;
          db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?').run(
            newStock,
            now,
            item.product_id
          );
          if (newStock === 0) {
            db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = ? WHERE id = ?").run(
              now,
              item.product_id
            );
            const msg = `${item.product_name} reached 0 stock after order ${payment.order_number}.`;
            db.prepare(
              `INSERT INTO notifications (target_audience, title, message, type, link_url)
               VALUES ('admin', 'Out of Stock Alert', ?, 'warning', '/admin?tab=inventory')`
            ).run(msg);
            pendingPushEvents.push({
              audience: ['admin', 'staff'],
              title: 'Out of Stock Alert',
              body: msg,
              url: '/admin?tab=inventory',
              tag: `dtb-stock-${item.product_id}`,
            });
          } else if (newStock <= inv.low_stock_threshold) {
            const msg = `${item.product_name} is down to ${newStock} units.`;
            db.prepare(
              `INSERT INTO notifications (target_audience, title, message, type, link_url)
               VALUES ('admin', 'Low Stock Alert', ?, 'warning', '/admin?tab=inventory')`
            ).run(msg);
            pendingPushEvents.push({
              audience: ['admin', 'staff'],
              title: 'Low Stock Alert',
              body: msg,
              url: '/admin?tab=inventory',
              tag: `dtb-stock-${item.product_id}`,
            });
          }
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            item.product_id,
            inv.stock_qty,
            newStock,
            -item.quantity,
            `Order Payment Verified (${payment.order_number})`,
            payment.order_id
          );
        }
      }

      let existingMeta: Record<string, unknown> = {};
      try {
        existingMeta = JSON.parse(payment.raw_metadata_json || '{}');
      } catch {
        existingMeta = {};
      }
      const mergedMeta = { ...existingMeta, ...(params.rawMetadata || {}) };

      db.prepare(
        `UPDATE payments SET status = 'Paid', payment_intent_id = COALESCE(?, payment_intent_id),
         verified_at = ?, raw_metadata_json = ?, updated_at = ? WHERE id = ?`
      ).run(
        params.paymentIntentId || null,
        now,
        JSON.stringify(mergedMeta),
        now,
        payment.id
      );

      const nextOrderStatus = payment.order_status === 'Pending Payment' ? 'Paid' : payment.order_status;
      db.prepare(
        `UPDATE orders SET payment_status = 'Paid', order_status = ?, updated_at = ? WHERE id = ?`
      ).run(nextOrderStatus, now, payment.order_id);

      // Customer + Admin notifications
      const custMsg = `Payment for order ${payment.order_number} via ${payment.payment_method} has been verified.`;
      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Payment Confirmed', ?, 'success', ?)`
        ).run(payment.user_id, custMsg, `/track/${payment.order_number}`);
      }
      pendingPushEvents.push({
        audience: 'customer',
        userId: payment.user_id,
        orderNumber: payment.order_number,
        title: 'Payment Confirmed',
        body: custMsg,
        url: `/track/${payment.order_number}`,
        tag: `dtb-order-${payment.order_number}`,
      });

      const adminMsg = `Order ${payment.order_number} (${payment.customer_name}) paid ₱${(payment.amount_centavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })}${payment.is_simulated ? ' [Simulated]' : ''}.`;
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'New Paid Order', ?, 'success', '/admin?tab=orders')`
      ).run(adminMsg);
      pendingPushEvents.push({
        audience: ['admin', 'staff'],
        title: 'New Paid Order',
        body: adminMsg,
        url: '/admin?tab=orders',
        tag: `dtb-paid-${payment.order_number}`,
      });
    } else if (params.outcome === 'failed' || params.outcome === 'cancelled') {
      const nextPayStatus = params.outcome === 'failed' ? 'Failed' : 'Cancelled';
      const nextOrdStatus = params.outcome === 'cancelled' ? 'Cancelled' : 'Pending Payment';

      const hadDeduction = Boolean(
        db
          .prepare('SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1')
          .get(payment.order_id)
      );
      const alreadyRestored = Boolean(
        db
          .prepare('SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed > 0 LIMIT 1')
          .get(payment.order_id)
      );
      if (hadDeduction && !alreadyRestored) {
        const items = db
          .prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?')
          .all(payment.order_id) as { product_id: number; quantity: number }[];
        for (const item of items) {
          const inv = db
            .prepare('SELECT stock_qty FROM inventory WHERE product_id = ?')
            .get(item.product_id) as { stock_qty: number } | undefined;
          if (!inv) continue;
          const restored = inv.stock_qty + item.quantity;
          db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?').run(
            restored,
            now,
            item.product_id
          );
          db.prepare(
            "UPDATE products SET status = 'Active', updated_at = ? WHERE id = ? AND status = 'Out of Stock'"
          ).run(now, item.product_id);
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            item.product_id,
            inv.stock_qty,
            restored,
            item.quantity,
            `Payment ${nextPayStatus} - Stock Restored (${payment.order_number})`,
            payment.order_id
          );
        }
      }

      db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(
        nextPayStatus,
        now,
        payment.id
      );
      db.prepare('UPDATE orders SET payment_status = ?, order_status = ?, updated_at = ? WHERE id = ?').run(
        nextPayStatus,
        nextOrdStatus,
        now,
        payment.order_id
      );

      const custMsg = `Your payment attempt for order ${payment.order_number} was ${nextPayStatus.toLowerCase()}.`;
      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', ?, ?, 'error', ?)`
        ).run(
          payment.user_id,
          `Payment ${nextPayStatus}`,
          custMsg,
          `/track/${payment.order_number}`
        );
      }
      pendingPushEvents.push({
        audience: 'customer',
        userId: payment.user_id,
        orderNumber: payment.order_number,
        title: `Payment ${nextPayStatus}`,
        body: custMsg,
        url: `/track/${payment.order_number}`,
        tag: `dtb-order-${payment.order_number}`,
      });

      const adminMsg = `Payment for order ${payment.order_number} (${payment.payment_method}) ${nextPayStatus.toLowerCase()}.`;
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', ?, ?, 'error', '/admin?tab=payments')`
      ).run(`Payment ${nextPayStatus}`, adminMsg);
      pendingPushEvents.push({
        audience: ['admin', 'staff'],
        title: `Payment ${nextPayStatus}`,
        body: adminMsg,
        url: '/admin?tab=payments',
        tag: `dtb-pay-${payment.order_number}`,
      });
    }

    if (params.eventId) {
      db.prepare('UPDATE payment_webhook_events SET processed = 1, processed_at = ? WHERE event_id = ?').run(
        now,
        params.eventId
      );
    }

    return {
      result: { ok: true, message: `Payment updated to ${params.outcome}.`, orderNumber: payment.order_number },
      pendingPushEvents,
    };
  });

  const outcome = tx();
  for (const evt of outcome.pendingPushEvents) {
    void sendPushNotification(evt);
  }
  return outcome.result;
}

/**
 * Helper used exclusively by the Sandbox PayMongo Checkout Simulator to emit an authentic
 * HMAC-signed webhook payload to the local webhook handler logic.
 */
export function buildSignedSandboxWebhookPayload(params: {
  checkoutSessionId: string;
  orderNumber: string;
  amountCentavos: number;
  outcome: 'paid' | 'failed' | 'cancelled';
}) {
  const eventType =
    params.outcome === 'paid'
      ? 'checkout_session.payment.paid'
      : params.outcome === 'failed'
      ? 'payment.failed'
      : 'checkout_session.cancelled';

  const bodyObj = {
    data: {
      id: `evt_sim_${crypto.randomBytes(8).toString('hex')}`,
      type: 'event',
      attributes: {
        type: eventType,
        data: {
          id: params.checkoutSessionId,
          type: 'checkout_session',
          attributes: {
            reference_number: params.orderNumber,
            amount: params.amountCentavos,
            payment_intent: {
              id: `pi_sim_${crypto.randomBytes(6).toString('hex')}`,
              attributes: {
                amount: params.amountCentavos,
                status: params.outcome === 'paid' ? 'succeeded' : params.outcome,
              },
            },
          },
        },
      },
    },
  };

  const rawBody = JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1000);
  const signature = signPayMongoStyleWebhook(rawBody, ts, getSandboxWebhookSecret());
  return { rawBody, signature };
}
