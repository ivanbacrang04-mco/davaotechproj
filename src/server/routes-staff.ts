import { Router, type Response, type NextFunction } from 'express';
import { db } from './db.ts';
import { requireAuth } from './routes-auth.ts';
import { sanitizeText, type AuthedRequest } from './security.ts';
import {
  verifyCheckoutSessionWithProvider,
  applyVerifiedPaymentOutcome,
  isPayMongoConfigured,
} from './paymongo.ts';
import { sendPushNotification } from './push.ts';
import { emitLiveSync } from './realtime.ts';
import type { OrderStatus, RoleName } from '../shared/types.ts';

export const staffRouter = Router();

const STAFF_ROLES: RoleName[] = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'];

function requireStaffRole(allowedRoles: RoleName[] = STAFF_ROLES) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!STAFF_ROLES.includes(req.authUser.role) || !allowedRoles.includes(req.authUser.role)) {
      return res.status(403).json({
        error: 'Staff authorization required.',
      });
    }
    next();
  };
}

function logStaffAudit(
  req: AuthedRequest,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown> = {}
) {
  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.authUser!.id,
    req.authUser!.email,
    req.authUser!.role,
    action,
    entityType,
    entityId,
    JSON.stringify(details),
    req.ip || ''
  );
}

staffRouter.use(requireAuth);
staffRouter.use(requireStaffRole());

// Operational Summary Queue (Non-financial, limited view for Staff)
staffRouter.get('/overview', (_req, res) => {
  const pendingOrders = (
    db
      .prepare(
        "SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Pending Payment', 'Paid', 'Processing', 'Preparing Order')"
      )
      .get() as { c: number }
  ).c;
  const readyForPickupOrders = (
    db.prepare("SELECT COUNT(*) as c FROM orders WHERE order_status = 'Ready for Pickup'").get() as {
      c: number;
    }
  ).c;
  const inTransitOrders = (
    db
      .prepare("SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Shipped', 'Out for Delivery')")
      .get() as { c: number }
  ).c;
  const lowStockCount = (
    db.prepare('SELECT COUNT(*) as c FROM inventory WHERE stock_qty <= low_stock_threshold').get() as {
      c: number;
    }
  ).c;
  const pendingPayments = (
    db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Pending'").get() as { c: number }
  ).c;
  const openInquiries = (
    db
      .prepare("SELECT COUNT(*) as c FROM support_inquiries WHERE status IN ('Open', 'In Progress')")
      .get() as { c: number }
  ).c;

  const activeOrders = db
    .prepare(
      `SELECT o.id, o.order_number, o.customer_name, o.payment_status, o.order_status, o.created_at, s.shipping_method
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE o.order_status NOT IN ('Delivered', 'Cancelled', 'Refunded')
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT 10`
    )
    .all();

  const lowStockAlerts = db
    .prepare(
      `SELECT p.id, p.sku, p.name, i.stock_qty, i.low_stock_threshold, p.status
       FROM inventory i JOIN products p ON p.id = i.product_id
       WHERE i.stock_qty <= i.low_stock_threshold
       ORDER BY i.stock_qty ASC
       LIMIT 10`
    )
    .all();

  res.json({
    queue: {
      pendingOrders,
      readyForPickupOrders,
      inTransitOrders,
      lowStockCount,
      pendingPayments,
      openInquiries,
    },
    activeOrders,
    lowStockAlerts,
  });
});

// Orders & Sales Fulfillment (Direct access for all Staff)
staffRouter.get('/orders', (_req, res) => {
  const orders = db
    .prepare(
      `SELECT o.id, o.order_number, o.customer_name, o.customer_email, o.customer_phone,
              o.shipping_address, o.city, o.province, o.postal_code, o.order_notes,
              o.subtotal_centavos, o.discount_centavos, o.shipping_fee_centavos, o.total_centavos,
              o.payment_status, o.order_status, o.is_simulated, o.created_at,
              s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at,
              p.payment_method, p.transaction_ref
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all() as Record<string, unknown>[];

  const items = db.prepare('SELECT * FROM order_items').all() as { order_id: number }[];
  const enriched = orders.map((o) => ({
    ...o,
    items: items.filter((i) => i.order_id === Number(o.id)),
  }));
  res.json(enriched);
});

const STAFF_FULFILLMENT_STATUSES: OrderStatus[] = [
  'Processing',
  'Preparing Order',
  'Ready for Pickup',
  'Shipped',
  'Out for Delivery',
  'Delivered',
];

staffRouter.put('/orders/:id/status', (req: AuthedRequest, res) => {
  const oid = Number(req.params.id);
  const nextStatus = req.body?.orderStatus as OrderStatus;

  if (!STAFF_FULFILLMENT_STATUSES.includes(nextStatus)) {
    return res.status(403).json({
      error: 'Staff can only update fulfillment stages (Processing through Delivered). Cancellations and refunds require Store Admin.',
    });
  }

  const order = db.prepare('SELECT id, order_number, user_id, order_status FROM orders WHERE id = ?').get(oid) as
    | { id: number; order_number: string; user_id: number | null; order_status: string }
    | undefined;
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  if (order.order_status === 'Cancelled' || order.order_status === 'Refunded') {
    return res.status(400).json({ error: `Order is already ${order.order_status} and locked.` });
  }

  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare('UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, oid);
    if (nextStatus === 'Shipped') {
      db.prepare('UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?').run(
        now,
        now,
        oid
      );
    } else if (nextStatus === 'Delivered') {
      db.prepare('UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?').run(
        now,
        now,
        oid
      );
    }

    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'Staff Updated Order', ?, 'info', '/admin?tab=orders')`
    ).run(`${req.authUser!.fullName} (${req.authUser!.role}) set ${order.order_number} to ${nextStatus}.`);
  })();

  void sendPushNotification({
    audience: 'admin',
    title: 'Staff Updated Order',
    body: `${req.authUser!.fullName} (${req.authUser!.role}) set ${order.order_number} to ${nextStatus}.`,
    url: '/admin?tab=orders',
    tag: `dtb-staff-order-${order.order_number}`,
  });

  void sendPushNotification({
    audience: 'customer',
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Order ${nextStatus}`,
    body: `Order ${order.order_number} status updated to ${nextStatus}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-order-${order.order_number}`,
  });

  logStaffAudit(req, 'STAFF_UPDATE_ORDER_STATUS', 'orders', String(oid), {
    orderNumber: order.order_number,
    from: order.order_status,
    to: nextStatus,
  });
  emitLiveSync(['orders'], { source: 'staff', orderId: oid });
  res.json({ message: `Order ${order.order_number} updated to ${nextStatus}.` });
});

staffRouter.put('/orders/:id/shipping', (req: AuthedRequest, res) => {
  const oid = Number(req.params.id);
  const carrier = sanitizeText(req.body?.carrier, 80);
  const trackingNumber = sanitizeText(req.body?.trackingNumber, 120);
  const estimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 80);

  const order = db.prepare('SELECT id, order_number, user_id FROM orders WHERE id = ?').get(oid) as
    | { id: number; order_number: string; user_id: number | null }
    | undefined;
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  db.prepare(
    `INSERT INTO shipping (order_id, carrier, tracking_number, estimated_delivery, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(order_id) DO UPDATE SET
       carrier = excluded.carrier,
       tracking_number = excluded.tracking_number,
       estimated_delivery = excluded.estimated_delivery,
       updated_at = datetime('now')`
  ).run(oid, carrier, trackingNumber, estimatedDelivery);

  void sendPushNotification({
    audience: 'customer',
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Shipping Update (${order.order_number})`,
    body: trackingNumber
      ? `Courier: ${carrier || 'Assigned'} · Tracking #${trackingNumber}`
      : `Delivery tracking details updated for order ${order.order_number}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-ship-${order.order_number}`,
  });

  logStaffAudit(req, 'STAFF_UPDATE_SHIPPING', 'shipping', String(oid), {
    orderNumber: order.order_number,
    carrier,
    trackingNumber,
  });
  emitLiveSync(['orders'], { source: 'staff', orderId: oid });
  res.json({ message: 'Courier tracking details updated.' });
});

function parseValidCoord(latRaw: unknown, lngRaw: unknown): { lat: number; lng: number } | null {
  if (latRaw === undefined || latRaw === null || latRaw === '' || lngRaw === undefined || lngRaw === null || lngRaw === '') {
    return null;
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

// Live Grab-style Rider & Customer GPS Tracking Sync
staffRouter.put('/orders/:id/location', (req: AuthedRequest, res) => {
  const oid = Number(req.params.id);
  const order = db.prepare('SELECT id, order_number, user_id, order_status FROM orders WHERE id = ?').get(oid) as
    | { id: number; order_number: string; user_id: number | null; order_status: string }
    | undefined;
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  const riderCoords = parseValidCoord(req.body?.riderLat, req.body?.riderLng);
  const customerCoords = parseValidCoord(req.body?.customerLat, req.body?.customerLng);
  const riderHeading =
    req.body?.riderHeading !== undefined && req.body?.riderHeading !== null && Number.isFinite(Number(req.body.riderHeading))
      ? Number(req.body.riderHeading)
      : null;
  const riderName = sanitizeText(req.body?.riderName, 100);
  const riderPhone = sanitizeText(req.body?.riderPhone, 40);
  const riderStatus = sanitizeText(req.body?.riderStatus, 80);
  const requestedOrderStatus = req.body?.orderStatus as OrderStatus | undefined;

  if (!riderCoords && !customerCoords && !riderStatus && !riderName) {
    return res.status(400).json({ error: 'Provide valid rider GPS coordinates or delivery status.' });
  }

  const existingShip = db
    .prepare('SELECT * FROM shipping WHERE order_id = ?')
    .get(oid) as Record<string, unknown> | undefined;

  const nextRiderLat = riderCoords ? riderCoords.lat : (existingShip?.rider_lat as number | null) ?? null;
  const nextRiderLng = riderCoords ? riderCoords.lng : (existingShip?.rider_lng as number | null) ?? null;
  const nextCustomerLat = customerCoords
    ? customerCoords.lat
    : (existingShip?.customer_lat as number | null) ?? null;
  const nextCustomerLng = customerCoords
    ? customerCoords.lng
    : (existingShip?.customer_lng as number | null) ?? null;
  const nextRiderName = riderName || String(existingShip?.rider_name || req.authUser!.fullName);
  const nextRiderPhone = riderPhone || String(existingShip?.rider_phone || '');
  const nextRiderStatus = riderStatus || String(existingShip?.rider_status || 'On the way');
  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO shipping (
         order_id, customer_lat, customer_lng, rider_lat, rider_lng, rider_heading,
         rider_name, rider_phone, rider_status, rider_updated_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         customer_lat = excluded.customer_lat,
         customer_lng = excluded.customer_lng,
         rider_lat = excluded.rider_lat,
         rider_lng = excluded.rider_lng,
         rider_heading = COALESCE(excluded.rider_heading, shipping.rider_heading),
         rider_name = excluded.rider_name,
         rider_phone = excluded.rider_phone,
         rider_status = excluded.rider_status,
         rider_updated_at = excluded.rider_updated_at,
         updated_at = excluded.updated_at`
    ).run(
      oid,
      nextCustomerLat,
      nextCustomerLng,
      nextRiderLat,
      nextRiderLng,
      riderHeading,
      nextRiderName,
      nextRiderPhone,
      nextRiderStatus,
      now,
      now
    );

    if (
      requestedOrderStatus &&
      STAFF_FULFILLMENT_STATUSES.includes(requestedOrderStatus) &&
      order.order_status !== 'Cancelled' &&
      order.order_status !== 'Refunded' &&
      order.order_status !== requestedOrderStatus
    ) {
      db.prepare('UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?').run(
        requestedOrderStatus,
        now,
        oid
      );
      if (requestedOrderStatus === 'Shipped') {
        db.prepare('UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?').run(
          now,
          now,
          oid
        );
      } else if (requestedOrderStatus === 'Delivered') {
        db.prepare('UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?').run(
          now,
          now,
          oid
        );
      }
    }
  })();

  emitLiveSync(['orders'], { source: 'staff', orderId: oid });
  res.json({
    ok: true,
    orderId: oid,
    riderLat: nextRiderLat,
    riderLng: nextRiderLng,
    customerLat: nextCustomerLat,
    customerLng: nextCustomerLng,
    riderName: nextRiderName,
    riderPhone: nextRiderPhone,
    riderStatus: nextRiderStatus,
    riderUpdatedAt: now,
  });
});

// Inventory Stock Control (Direct access for all Staff)
staffRouter.get('/inventory', (_req, res) => {
  const stockList = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.status, p.price_centavos, p.sale_price_centavos, p.updated_at as product_updated_at,
              COALESCE(NULLIF((SELECT GROUP_CONCAT(c2.name, ', ') FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id), ''), c.name) as category_name,
              b.name as brand_name,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location, i.updated_at
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       JOIN categories c ON c.id = p.category_id
       JOIN brands b ON b.id = p.brand_id
       ORDER BY i.stock_qty ASC, p.name ASC`
    )
    .all();

  const logs = db
    .prepare(
      `SELECT l.*, p.name as product_name, p.sku, u.full_name as staff_name
       FROM inventory_logs l
       JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.staff_user_id
       ORDER BY l.created_at DESC, l.id DESC LIMIT 50`
    )
    .all();

  res.json({ stockList, logs });
});

staffRouter.post('/inventory/adjust', (req: AuthedRequest, res) => {
  const productId = Number(req.body?.productId);
  const actionType = req.body?.actionType as 'in' | 'out' | 'set';
  const rawQty = Number(req.body?.quantity);
  const qty = Number.isFinite(rawQty) ? Math.floor(rawQty) : NaN;
  const reason =
    sanitizeText(req.body?.reason, 200) ||
    (actionType === 'in' ? 'Stock In' : actionType === 'out' ? 'Stock Out' : 'Direct Stock Update');

  if (
    !productId ||
    !['in', 'out', 'set'].includes(actionType) ||
    !Number.isFinite(qty) ||
    qty < 0 ||
    ((actionType === 'in' || actionType === 'out') && qty <= 0)
  ) {
    return res.status(400).json({
      error:
        actionType === 'set'
          ? 'Enter a valid stock count (0 or higher).'
          : 'Select Stock In or Stock Out with a quantity greater than 0.',
    });
  }

  try {
    const result = db.transaction(() => {
      const inv = db
        .prepare('SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?')
        .get(productId) as { stock_qty: number; low_stock_threshold: number } | undefined;
      const prod = db.prepare('SELECT name, status FROM products WHERE id = ?').get(productId) as
        | { name: string; status: string }
        | undefined;
      if (!inv || !prod) throw new Error('Product inventory record not found.');

      const nextStock =
        actionType === 'in'
          ? inv.stock_qty + qty
          : actionType === 'out'
          ? inv.stock_qty - qty
          : qty;
      if (nextStock < 0) {
        throw new Error(`Cannot reduce stock below 0 (current stock: ${inv.stock_qty}).`);
      }

      db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
        nextStock,
        productId
      );

      if (nextStock === 0 && prod.status === 'Active') {
        db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = datetime('now') WHERE id = ?").run(
          productId
        );
      } else if (nextStock > 0 && prod.status === 'Out of Stock') {
        db.prepare("UPDATE products SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(productId);
      }

      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(productId, inv.stock_qty, nextStock, nextStock - inv.stock_qty, reason, req.authUser!.id);

      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', ?, ?, ?, '/admin?tab=inventory')`
      ).run(
        nextStock <= inv.low_stock_threshold ? 'Low Stock Alert (Staff Update)' : 'Staff Stock Adjustment',
        `${req.authUser!.fullName} adjusted ${prod.name}: ${inv.stock_qty} → ${nextStock} units (${reason}).`,
        nextStock <= inv.low_stock_threshold ? 'warning' : 'info'
      );

      return {
        previousStock: inv.stock_qty,
        newStock: nextStock,
        productName: prod.name,
        isLow: nextStock <= inv.low_stock_threshold,
      };
    })();

    if (result.isLow) {
      void sendPushNotification({
        audience: 'admin',
        title: 'Low Stock Alert (Staff Update)',
        body: `${req.authUser!.fullName} adjusted ${result.productName}: ${result.previousStock} → ${result.newStock} units (${reason}).`,
        url: '/admin?tab=inventory',
        tag: `dtb-stock-${productId}`,
      });
    }

    logStaffAudit(req, 'STAFF_ADJUST_INVENTORY', 'inventory', String(productId), {
      actionType,
      qty,
      reason,
      previousStock: result.previousStock,
      newStock: result.newStock,
    });
    emitLiveSync(['inventory', 'products'], { source: 'staff', productId });
    res.json({ previousStock: result.previousStock, newStock: result.newStock });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Inventory adjustment failed.' });
  }
});

// Payment Verification (Direct access for all Staff)
staffRouter.get('/payments', (_req, res) => {
  const transactions = db
    .prepare(
      `SELECT p.id, p.transaction_ref, p.provider, p.checkout_session_id, p.payment_method, p.amount_centavos,
              p.status, p.is_simulated, p.raw_metadata_json, p.created_at, o.order_number, o.customer_name, o.order_status
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all();

  res.json({ transactions, paymongoConfigured: isPayMongoConfigured() });
});

staffRouter.post('/payments/:id/verify', async (req: AuthedRequest, res) => {
  const pid = Number(req.params.id);
  const payment = db
    .prepare(
      `SELECT p.*, o.order_number
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`
    )
    .get(pid) as
    | {
        id: number;
        order_number: string;
        checkout_session_id: string | null;
        payment_method: string;
        status: string;
      }
    | undefined;

  if (!payment) return res.status(404).json({ error: 'Payment record not found.' });
  if (!payment.checkout_session_id) {
    if (payment.status === 'Paid') {
      return res.json({
        providerStatus: 'paid',
        isSimulated: false,
        message: 'Payment is already marked as Paid.',
      });
    }
    try {
      const outcome = applyVerifiedPaymentOutcome({
        orderNumber: payment.order_number,
        outcome: 'paid',
        rawMetadata: { verifiedByStaff: req.authUser!.fullName },
      });
      if (!outcome.ok) {
        return res.status(400).json({ error: outcome.message });
      }
      logStaffAudit(req, 'STAFF_VERIFY_PAYMENT', 'payments', String(pid), {
        paymentMethod: payment.payment_method,
        orderNumber: payment.order_number,
      });
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'Staff Verified Payment', ?, 'info', '/admin?tab=payments')`
      ).run(`${req.authUser!.fullName} confirmed ${payment.payment_method} payment for ${payment.order_number}.`);

      void sendPushNotification({
        audience: 'admin',
        title: 'Staff Verified Payment',
        body: `${req.authUser!.fullName} confirmed ${payment.payment_method} payment for ${payment.order_number}.`,
        url: '/admin?tab=payments',
        tag: `dtb-staff-pay-${payment.order_number}`,
      });

      emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'staff' });
      return res.json({
        providerStatus: 'paid',
        isSimulated: false,
        message: `${payment.payment_method} payment confirmed & marked Paid.`,
      });
    } catch (err: unknown) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to verify payment.',
      });
    }
  }

  try {
    const verification = await verifyCheckoutSessionWithProvider(payment.checkout_session_id);
    if (verification.providerStatus === 'paid' && payment.status !== 'Paid') {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: 'paid',
        reportedAmountCentavos: verification.amountCentavos,
        paymentIntentId: verification.paymentIntentId,
      });
    } else if (verification.providerStatus === 'failed' && payment.status === 'Pending') {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: 'failed',
      });
    }
    logStaffAudit(req, 'STAFF_VERIFY_PAYMENT', 'payments', String(pid), {
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
    });
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'Staff Verified Payment', ?, 'info', '/admin?tab=payments')`
    ).run(`${req.authUser!.fullName} verified ${payment.order_number} (${verification.providerStatus}).`);

    void sendPushNotification({
      audience: 'admin',
      title: 'Staff Verified Payment',
      body: `${req.authUser!.fullName} verified ${payment.order_number} (${verification.providerStatus}).`,
      url: '/admin?tab=payments',
      tag: `dtb-staff-pay-${payment.order_number}`,
    });

    emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'staff' });
    res.json({
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
      message: `Verified via ${verification.isSimulated ? 'Sandbox Gateway' : 'PayMongo API'}: ${verification.providerStatus}`,
    });
  } catch (err: unknown) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'PayMongo verification failed.' });
  }
});

// Customer Inquiries (Direct access for all Staff)
staffRouter.get('/inquiries', (_req, res) => {
  const inquiries = db
    .prepare('SELECT id, name, email, inquiry_type, reference_code, subject, message, status, created_at FROM support_inquiries ORDER BY created_at DESC LIMIT 60')
    .all();
  res.json(inquiries);
});

staffRouter.put('/inquiries/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const status = ['Open', 'In Progress', 'Resolved'].includes(req.body?.status) ? req.body.status : 'Resolved';
  const info = db.prepare('UPDATE support_inquiries SET status = ? WHERE id = ?').run(status, id);
  if (info.changes === 0) return res.status(404).json({ error: 'Inquiry not found.' });
  logStaffAudit(req, 'STAFF_UPDATE_INQUIRY_STATUS', 'support_inquiries', String(id), { status });
  emitLiveSync(['inquiries'], { source: 'staff' });
  res.json({ ok: true });
});
