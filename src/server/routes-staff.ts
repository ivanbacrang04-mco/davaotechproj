import crypto from 'node:crypto';
import { Router, type Response, type NextFunction } from 'express';
import { db, checkpointDatabase } from './db.ts';
import { requireAuth } from './routes-auth.ts';
import { sanitizeText, isValidHttpUrl, type AuthedRequest } from './security.ts';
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

function resolveOrHydrateStaffOrder(
  rawId: unknown,
  rawOrderNumber: unknown,
  fallbackOrder?: Record<string, unknown>
): { id: number; order_number: string; user_id: number | null; order_status: string } | undefined {
  const oid = Number(rawId);
  const orderNum = sanitizeText(rawOrderNumber || fallbackOrder?.order_number || fallbackOrder?.orderNumber, 64).toUpperCase();

  let order = (
    Number.isInteger(oid) && oid > 0
      ? db.prepare('SELECT id, order_number, user_id, order_status FROM orders WHERE id = ?').get(oid)
      : undefined
  ) as { id: number; order_number: string; user_id: number | null; order_status: string } | undefined;

  if (!order && orderNum) {
    order = db
      .prepare('SELECT id, order_number, user_id, order_status FROM orders WHERE UPPER(order_number) = UPPER(?) LIMIT 1')
      .get(orderNum) as typeof order;
  }

  if (!order && orderNum && /^[A-Z0-9_-]{4,64}$/.test(orderNum)) {
    const fb = fallbackOrder || {};
    const custName = sanitizeText(fb.customer_name || fb.customerName, 120) || 'Customer';
    const custEmail = sanitizeText(fb.customer_email || fb.customerEmail, 160) || 'customer@davaotechbargain.local';
    const custPhone = sanitizeText(fb.customer_phone || fb.customerPhone, 40);
    const shipAddr = sanitizeText(fb.shipping_address || fb.shippingAddress, 300) || 'Davao City';
    const city = sanitizeText(fb.city, 80) || 'Davao City';
    const province = sanitizeText(fb.province, 80) || 'Davao del Sur';
    const postal = sanitizeText(fb.postal_code || fb.postalCode, 20) || '8000';
    const notes = sanitizeText(fb.order_notes || fb.orderNotes, 600);
    const subtotal = Math.max(0, Math.round(Number(fb.subtotal_centavos ?? fb.subtotalCentavos ?? 0)));
    const discount = Math.max(0, Math.round(Number(fb.discount_centavos ?? fb.discountCentavos ?? 0)));
    const shippingFee = Math.max(0, Math.round(Number(fb.shipping_fee_centavos ?? fb.shippingFeeCentavos ?? 0)));
    const total = Math.max(0, Math.round(Number(fb.total_centavos ?? fb.totalCentavos ?? subtotal - discount + shippingFee)));
    const payStatusRaw = sanitizeText(fb.payment_status || fb.paymentStatus, 40);
    const payStatus = ['Pending', 'Paid', 'Failed', 'Cancelled', 'Refunded', 'Partially Refunded'].includes(payStatusRaw)
      ? payStatusRaw
      : 'Pending';
    const ordStatusRaw = sanitizeText(fb.order_status || fb.orderStatus, 40);
    const ordStatus = STAFF_FULFILLMENT_STATUSES.includes(ordStatusRaw as OrderStatus)
      ? ordStatusRaw
      : 'Processing';

    const info = db
      .prepare(
        `INSERT INTO orders (
           order_number, user_id, customer_name, customer_email, customer_phone,
           shipping_address, city, province, postal_code, order_notes,
           subtotal_centavos, discount_centavos, shipping_fee_centavos, tax_centavos, total_centavos,
           payment_status, order_status
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(orderNum, custName, custEmail, custPhone, shipAddr, city, province, postal, notes, subtotal, discount, shippingFee, total, payStatus, ordStatus);
    const newOid = Number(info.lastInsertRowid);

    db.prepare(
      `INSERT OR IGNORE INTO shipping (order_id, carrier, tracking_number, shipping_method, estimated_delivery)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      newOid,
      sanitizeText(fb.carrier, 80) || 'DTB Express Dispatch',
      sanitizeText(fb.tracking_number || fb.trackingNumber, 120),
      sanitizeText(fb.shipping_method || fb.shippingMethod, 80) || 'Door-to-Door Delivery',
      sanitizeText(fb.estimated_delivery || fb.estimatedDelivery, 80)
    );

    order = {
      id: newOid,
      order_number: orderNum,
      user_id: null,
      order_status: ordStatus,
    };
  }

  return order;
}

staffRouter.put('/orders/:id/status', (req: AuthedRequest, res) => {
  const nextStatus = req.body?.orderStatus as OrderStatus;

  if (!STAFF_FULFILLMENT_STATUSES.includes(nextStatus)) {
    return res.status(403).json({
      error: 'Staff can only update fulfillment stages (Processing through Delivered). Cancellations and refunds require Store Admin.',
    });
  }

  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === 'object' ? req.body.fallbackOrder : undefined
  );
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const oid = order.id;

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

  checkpointDatabase();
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
  res.json({ message: `Order ${order.order_number} updated to ${nextStatus}.`, orderId: oid });
});

staffRouter.put('/orders/:id/shipping', (req: AuthedRequest, res) => {
  const carrier = sanitizeText(req.body?.carrier, 80);
  const trackingNumber = sanitizeText(req.body?.trackingNumber, 120);
  const estimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 80);

  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === 'object' ? req.body.fallbackOrder : undefined
  );
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const oid = order.id;

  db.prepare(
    `INSERT INTO shipping (order_id, carrier, tracking_number, estimated_delivery, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(order_id) DO UPDATE SET
       carrier = excluded.carrier,
       tracking_number = excluded.tracking_number,
       estimated_delivery = excluded.estimated_delivery,
       updated_at = datetime('now')`
  ).run(oid, carrier, trackingNumber, estimatedDelivery);

  checkpointDatabase();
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
  res.json({ message: 'Courier tracking details updated.', orderId: oid });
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
  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === 'object' ? req.body.fallbackOrder : undefined
  );
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const oid = order.id;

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

  checkpointDatabase();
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

function resolveSafeStaffImageUrl(raw: unknown): string {
  const val = sanitizeText(raw, 1_500_000);
  if (!val) return '';
  if (val.startsWith('/src/assets/images/') || val.startsWith('/uploads/products/')) return val;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(val)) return val.replace(/\s+/g, '');
  if (isValidHttpUrl(val)) return val;
  return '';
}

function resolveOrHydrateStaffProduct(
  rawProductId: unknown,
  rawSku: unknown,
  fallbackProduct: Record<string, unknown> | undefined
): { id: number; name: string; status: string; sku: string; stock_qty: number; low_stock_threshold: number } | undefined {
  const numericId = Number(rawProductId);
  const skuUpper = sanitizeText(rawSku || fallbackProduct?.sku, 64).toUpperCase();

  let prod = (
    Number.isInteger(numericId) && numericId > 0
      ? db.prepare('SELECT id, name, status, sku FROM products WHERE id = ?').get(numericId)
      : undefined
  ) as { id: number; name: string; status: string; sku: string } | undefined;

  if (!prod && skuUpper) {
    prod = db
      .prepare('SELECT id, name, status, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1')
      .get(skuUpper) as typeof prod;
  }

  if (!prod && fallbackProduct && skuUpper) {
    const fbName = sanitizeText(fallbackProduct.name, 160);
    const fbPrice = Math.max(100, Math.round(Number(fallbackProduct.price_centavos ?? fallbackProduct.priceCentavos ?? 0)));
    if (fbName && fbPrice > 0) {
      const defaultBrand = (db.prepare('SELECT id FROM brands ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined)?.id || 1;
      const defaultCat = (db.prepare('SELECT id FROM categories ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined)?.id || 1;
      const reqBrand = Number(fallbackProduct.brand_id ?? fallbackProduct.brandId ?? defaultBrand);
      const reqCat = Number(fallbackProduct.category_id ?? fallbackProduct.categoryId ?? defaultCat);
      const brandExists = db.prepare('SELECT id FROM brands WHERE id = ?').get(reqBrand) as { id: number } | undefined;
      const catExists = db.prepare('SELECT id FROM categories WHERE id = ?').get(reqCat) as { id: number } | undefined;
      const brandId = brandExists?.id || defaultBrand;
      const categoryId = catExists?.id || defaultCat;
      const slugBase = sanitizeText(fallbackProduct.slug, 140) || fbName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'product';
      const slug = `${slugBase}-${crypto.randomBytes(2).toString('hex')}`;
      const rawStatus = String(fallbackProduct.status || 'Active');
      const fbStatus = ['Active', 'Inactive', 'Out of Stock'].includes(rawStatus) ? rawStatus : 'Active';
      const fbSale = fallbackProduct.sale_price_centavos ?? fallbackProduct.salePriceCentavos;
      const saleCentavos = fbSale && Number(fbSale) > 0 ? Math.round(Number(fbSale)) : null;
      const fbStock = Math.max(0, Math.floor(Number(fallbackProduct.stock_qty ?? fallbackProduct.stockQty ?? 0)));
      const fbImg = resolveSafeStaffImageUrl(fallbackProduct.primary_image ?? fallbackProduct.primaryImageUrl);

      const info = db
        .prepare(
          `INSERT INTO products (sku, name, slug, brand_id, category_id, model, description, price_centavos, sale_price_centavos, warranty_info, status, is_featured)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          skuUpper,
          fbName,
          slug,
          brandId,
          categoryId,
          sanitizeText(fallbackProduct.model, 100),
          sanitizeText(fallbackProduct.description, 2000),
          fbPrice,
          saleCentavos,
          sanitizeText(fallbackProduct.warranty_info ?? fallbackProduct.warrantyInfo, 160),
          fbStatus,
          fallbackProduct.is_featured || fallbackProduct.isFeatured ? 1 : 0
        );
      const newPid = Number(info.lastInsertRowid);
      db.prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)').run(newPid, categoryId);
      db.prepare('INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)').run(newPid, fbStock);
      if (fbImg) {
        db.prepare('INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)').run(
          newPid,
          fbImg,
          fbName
        );
      }
      prod = { id: newPid, name: fbName, status: fbStatus, sku: skuUpper };
    }
  }

  if (!prod) return undefined;

  let inv = db
    .prepare('SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?')
    .get(prod.id) as { stock_qty: number; low_stock_threshold: number } | undefined;
  if (!inv) {
    const initialStock = Math.max(0, Math.floor(Number(fallbackProduct?.stock_qty ?? fallbackProduct?.stockQty ?? 0)));
    db.prepare('INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)').run(
      prod.id,
      initialStock
    );
    inv = { stock_qty: initialStock, low_stock_threshold: 5 };
  }

  return {
    id: prod.id,
    name: prod.name,
    status: prod.status,
    sku: prod.sku,
    stock_qty: inv.stock_qty,
    low_stock_threshold: inv.low_stock_threshold,
  };
}

// Inventory Stock Control (Direct access for all Staff)
staffRouter.get('/inventory', (_req, res) => {
  const stockList = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.slug, p.brand_id, p.category_id, p.model, p.description, p.warranty_info,
              p.status, p.price_centavos, p.sale_price_centavos, p.is_featured, p.updated_at as product_updated_at,
              (SELECT image_url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1) as primary_image,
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
  const rawProductId = req.body?.productId;
  const rawSku = req.body?.sku;
  const fallbackProduct =
    req.body?.fallbackProduct && typeof req.body.fallbackProduct === 'object'
      ? (req.body.fallbackProduct as Record<string, unknown>)
      : undefined;
  const actionType = req.body?.actionType as 'in' | 'out' | 'set';
  const rawQty = Number(req.body?.quantity);
  const qty = Number.isFinite(rawQty) ? Math.floor(rawQty) : NaN;
  const reason =
    sanitizeText(req.body?.reason, 200) ||
    (actionType === 'in' ? 'Stock In' : actionType === 'out' ? 'Stock Out' : 'Direct Stock Update');

  const hasIdOrSku = (Number(rawProductId) > 0) || Boolean(sanitizeText(rawSku || fallbackProduct?.sku, 64));
  if (
    !hasIdOrSku ||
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
      const target = resolveOrHydrateStaffProduct(rawProductId, rawSku, fallbackProduct);
      if (!target) throw new Error('Product inventory record not found.');

      const nextStock =
        actionType === 'in'
          ? target.stock_qty + qty
          : actionType === 'out'
          ? target.stock_qty - qty
          : qty;
      if (nextStock < 0) {
        throw new Error(`Cannot reduce stock below 0 (current stock: ${target.stock_qty}).`);
      }

      db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
        nextStock,
        target.id
      );

      if (nextStock === 0 && target.status === 'Active') {
        db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = datetime('now') WHERE id = ?").run(
          target.id
        );
      } else if (nextStock > 0 && target.status === 'Out of Stock') {
        db.prepare("UPDATE products SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(target.id);
      }

      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(target.id, target.stock_qty, nextStock, nextStock - target.stock_qty, reason, req.authUser!.id);

      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', ?, ?, ?, '/admin?tab=inventory')`
      ).run(
        nextStock <= target.low_stock_threshold ? 'Low Stock Alert (Staff Update)' : 'Staff Stock Adjustment',
        `${req.authUser!.fullName} adjusted ${target.name}: ${target.stock_qty} → ${nextStock} units (${reason}).`,
        nextStock <= target.low_stock_threshold ? 'warning' : 'info'
      );

      return {
        productId: target.id,
        sku: target.sku,
        previousStock: target.stock_qty,
        newStock: nextStock,
        productName: target.name,
        isLow: nextStock <= target.low_stock_threshold,
      };
    })();

    checkpointDatabase();
    if (result.isLow) {
      void sendPushNotification({
        audience: 'admin',
        title: 'Low Stock Alert (Staff Update)',
        body: `${req.authUser!.fullName} adjusted ${result.productName}: ${result.previousStock} → ${result.newStock} units (${reason}).`,
        url: '/admin?tab=inventory',
        tag: `dtb-stock-${result.productId}`,
      });
    }

    logStaffAudit(req, 'STAFF_ADJUST_INVENTORY', 'inventory', String(result.productId), {
      actionType,
      qty,
      reason,
      previousStock: result.previousStock,
      newStock: result.newStock,
    });
    emitLiveSync(['inventory', 'products'], { source: 'staff', productId: result.productId });
    res.json({ productId: result.productId, previousStock: result.previousStock, newStock: result.newStock });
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
  checkpointDatabase();
  logStaffAudit(req, 'STAFF_UPDATE_INQUIRY_STATUS', 'support_inquiries', String(id), { status });
  emitLiveSync(['inquiries'], { source: 'staff' });
  res.json({ ok: true });
});
