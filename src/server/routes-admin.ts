import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db, checkpointDatabase } from './db.ts';
import { IS_VERCEL, getUploadsRootDir } from './paths.ts';
import {
  requireAuth,
  buildSignedStaffSnapshotForRow,
  restoreStaffFromSnapshot,
  ALLOWED_STAFF_ROLES,
} from './routes-auth.ts';
import {
  hashPassword,
  verifyPassword,
  requirePermission,
  sanitizeText,
  isValidHttpUrl,
  normalizeHttpUrlInput,
  verifyFirebaseGoogleIdToken,
  verifyGmailMxRecord,
  GmailVerificationError,
  type AuthedRequest,
} from './security.ts';
import {
  verifyCheckoutSessionWithProvider,
  applyVerifiedPaymentOutcome,
  processPayMongoRefund,
  isPayMongoConfigured,
} from './paymongo.ts';
import { getPushStats, sendPushNotification, type PushAudience } from './push.ts';
import { emitLiveSync } from './realtime.ts';
import { validateRealGmailAddress } from '../shared/gmail.ts';
import { detectAddressLandmark } from '../shared/shipping.ts';
import type { OrderStatus } from '../shared/types.ts';

function resolveSafeImageUrl(raw: unknown, fallback = ''): string {
  const val = sanitizeText(raw, 1_500_000);
  if (!val) return fallback;
  if (val.startsWith('/src/assets/images/') || val.startsWith('/uploads/products/')) {
    return val;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(val)) {
    return val.replace(/\s+/g, '');
  }
  if (isValidHttpUrl(val)) {
    return val;
  }
  return fallback;
}

export const adminRouter = Router();

// All admin routes require valid authenticated Store Admin session (Staff use /api/staff/*)
adminRouter.use(requireAuth);
adminRouter.use((req: AuthedRequest, res, next) => {
  if (!req.authUser || (req.authUser.role !== 'Super Admin' && req.authUser.role !== 'Admin')) {
    return res.status(403).json({
      error: 'Restricted to Store Admin only. Use the Staff Portal for staff operations.',
    });
  }
  next();
});

function logAudit(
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

// A. Overview & Sales Charts (Daily, Weekly, Monthly, Yearly from actual DB records)
adminRouter.get('/overview', requirePermission('dashboard.view'), (_req, res) => {
  const revenueRow = db
    .prepare("SELECT COALESCE(SUM(amount_centavos), 0) as total FROM payments WHERE status = 'Paid'")
    .get() as { total: number };
  const totalOrders = (db.prepare('SELECT COUNT(*) as c FROM orders').get() as { c: number }).c;
  const totalCustomers = (
    db.prepare("SELECT COUNT(*) as c FROM user_roles WHERE role = 'Customer'").get() as { c: number }
  ).c;
  const totalProducts = (db.prepare('SELECT COUNT(*) as c FROM products').get() as { c: number }).c;
  const totalUnitsSold = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity), 0) as qty FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.payment_status = 'Paid'"
      )
      .get() as { qty: number }
  ).qty;
  const pendingOrders = (
    db
      .prepare("SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Pending Payment', 'Processing', 'Preparing Order')")
      .get() as { c: number }
  ).c;
  const pendingPayments = (
    db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Pending'").get() as { c: number }
  ).c;
  const successfulPayments = (
    db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Paid'").get() as { c: number }
  ).c;
  const failedPayments = (
    db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Failed'").get() as { c: number }
  ).c;
  const lowStockProducts = (
    db
      .prepare('SELECT COUNT(*) as c FROM inventory WHERE stock_qty <= low_stock_threshold')
      .get() as { c: number }
  ).c;

  const dailySales = db
    .prepare(
      `SELECT strftime('%Y-%m-%d', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-%m-%d', created_at)
       ORDER BY period ASC
       LIMIT 30`
    )
    .all();

  const weeklySales = db
    .prepare(
      `SELECT strftime('%Y-W%W', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-W%W', created_at)
       ORDER BY period ASC
       LIMIT 16`
    )
    .all();

  const monthlySales = db
    .prepare(
      `SELECT strftime('%Y-%m', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-%m', created_at)
       ORDER BY period ASC
       LIMIT 12`
    )
    .all();

  const yearlySales = db
    .prepare(
      `SELECT strftime('%Y', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y', created_at)
       ORDER BY period ASC`
    )
    .all();

  const recentOrders = db
    .prepare(
      `SELECT id, order_number, customer_name, total_centavos, payment_status, order_status, is_simulated, created_at
       FROM orders ORDER BY created_at DESC, id DESC LIMIT 8`
    )
    .all();

  const recentPayments = db
    .prepare(
      `SELECT p.id, p.transaction_ref, p.payment_method, p.amount_centavos, p.status, p.is_simulated, p.created_at, o.order_number, o.customer_name
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC LIMIT 8`
    )
    .all();

  const topProducts = db
    .prepare(
      `SELECT oi.product_name, oi.sku, SUM(oi.quantity) as units_sold, SUM(oi.line_total_centavos) as revenue_centavos
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.payment_status = 'Paid'
       GROUP BY oi.product_id
       ORDER BY units_sold DESC
       LIMIT 6`
    )
    .all();

  const inventoryAlerts = db
    .prepare(
      `SELECT p.id, p.sku, p.name, i.stock_qty, i.low_stock_threshold, p.status
       FROM inventory i JOIN products p ON p.id = i.product_id
       WHERE i.stock_qty <= i.low_stock_threshold
       ORDER BY i.stock_qty ASC`
    )
    .all();

  res.json({
    kpis: {
      totalRevenueCentavos: revenueRow.total,
      totalOrders,
      totalCustomers,
      totalProducts,
      totalUnitsSold,
      pendingOrders,
      pendingPayments,
      successfulPayments,
      failedPayments,
      lowStockProducts,
    },
    charts: { dailySales, weeklySales, monthlySales, yearlySales },
    recentOrders,
    recentPayments,
    topProducts,
    inventoryAlerts,
  });
});

function parseCategoryIds(body: Record<string, unknown> | undefined): number[] {
  const rawList = Array.isArray(body?.categoryIds)
    ? body.categoryIds
    : body?.categoryId !== undefined && body?.categoryId !== null
    ? [body.categoryId]
    : [];
  const unique: number[] = [];
  for (const item of rawList) {
    const id = Number(item);
    if (Number.isInteger(id) && id > 0 && !unique.includes(id)) {
      unique.push(id);
    }
  }
  return unique;
}

// B. Product Management
adminRouter.get('/products', requirePermission('products.manage'), (_req, res) => {
  const rows = db
    .prepare(
      `SELECT p.*, b.name as brand_name, c.name as category_name, c.parent_group,
              i.stock_qty, i.low_stock_threshold,
              (SELECT image_url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1) as primary_image
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       ORDER BY p.id DESC`
    )
    .all() as Record<string, unknown>[];

  if (rows.length === 0) {
    return res.json([]);
  }

  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => '?').join(',');
  const catLinks = db
    .prepare(
      `SELECT pc.product_id, c.id, c.name, c.slug, c.parent_group
       FROM product_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.product_id IN (${placeholders})
       ORDER BY c.display_order ASC, c.id ASC`
    )
    .all(...ids) as {
    product_id: number;
    id: number;
    name: string;
    slug: string;
    parent_group: string;
  }[];

  const enriched = rows.map((r) => {
    const pid = Number(r.id);
    const cats = catLinks
      .filter((cl) => cl.product_id === pid)
      .map(({ id, name, slug, parent_group }) => ({ id, name, slug, parent_group }));
    return {
      ...r,
      category_ids: cats.length > 0 ? cats.map((c) => c.id) : [Number(r.category_id)],
      category_name: cats.length > 0 ? cats.map((c) => c.name).join(', ') : String(r.category_name),
      categories: cats,
    };
  });

  res.json(enriched);
});

adminRouter.post('/products', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const name = sanitizeText(req.body?.name, 160);
  const sku = sanitizeText(req.body?.sku, 60).toUpperCase();
  const brandId = Number(req.body?.brandId);
  const categoryIds = parseCategoryIds(req.body);
  const model = sanitizeText(req.body?.model, 100);
  const description = sanitizeText(req.body?.description, 2000);
  const priceCentavos = Math.round(Number(req.body?.pricePeso || 0) * 100);
  const salePriceCentavos = req.body?.salePricePeso ? Math.round(Number(req.body.salePricePeso) * 100) : null;
  const warrantyInfo = sanitizeText(req.body?.warrantyInfo, 160) || '1 Year Local Warranty';
  const status = ['Active', 'Inactive', 'Out of Stock'].includes(req.body?.status) ? req.body.status : 'Active';
  const stockQty = Math.max(0, Math.floor(Number(req.body?.stockQty) || 0));
  const isFeatured = req.body?.isFeatured ? 1 : 0;
  const imageUrl = resolveSafeImageUrl(
    req.body?.imageUrl,
    '/src/assets/images/pc_chassis_airflow_1796350821547.jpg'
  );
  const specsObj = typeof req.body?.specs === 'object' && req.body.specs ? req.body.specs : {};

  if (!name || !sku || !brandId || categoryIds.length === 0 || priceCentavos <= 0) {
    return res.status(400).json({ error: 'Name, SKU, brand, at least one category, and positive price are required.' });
  }
  const catPlaceholders = categoryIds.map(() => '?').join(',');
  const validCats = db
    .prepare(`SELECT id FROM categories WHERE id IN (${catPlaceholders})`)
    .all(...categoryIds) as { id: number }[];
  if (validCats.length !== categoryIds.length) {
    return res.status(400).json({ error: 'Please select valid store categories.' });
  }
  const categoryId = categoryIds[0];

  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;

  try {
    const pid = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO products (
             sku, name, slug, brand_id, category_id, model, description,
             specs_json, price_centavos, sale_price_centavos, warranty_info,
             status, is_featured, is_new_arrival
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          sku,
          name,
          slug,
          brandId,
          categoryId,
          model,
          description,
          JSON.stringify(specsObj),
          priceCentavos,
          salePriceCentavos,
          warrantyInfo,
          stockQty === 0 && status === 'Active' ? 'Out of Stock' : status,
          isFeatured
        );
      const newId = Number(info.lastInsertRowid);
      const insertProdCat = db.prepare(
        'INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)'
      );
      for (const cid of categoryIds) {
        insertProdCat.run(newId, cid);
      }
      db.prepare('INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)').run(
        newId,
        imageUrl,
        name
      );
      db.prepare('INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)').run(
        newId,
        stockQty
      );
      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, 0, ?, ?, 'Initial Product Creation', ?)`
      ).run(newId, stockQty, stockQty, req.authUser!.id);
      return newId;
    })();

    checkpointDatabase();
    logAudit(req, 'CREATE_PRODUCT', 'products', String(pid), { sku, name, categoryIds });
    emitLiveSync(['products', 'inventory'], { source: 'admin', productId: pid });
    res.status(201).json({ id: pid, sku, slug, imageUrl, message: 'Product created.' });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'SKU or slug conflict.' });
  }
});

adminRouter.put('/products/:id', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const pid = Number(req.params.id);
  const name = sanitizeText(req.body?.name, 160);
  const sku = sanitizeText(req.body?.sku, 60).toUpperCase();
  const brandId = Number(req.body?.brandId);
  const categoryIds = parseCategoryIds(req.body);
  const model = sanitizeText(req.body?.model, 100);
  const description = sanitizeText(req.body?.description, 2000);
  const priceCentavos = Math.round(Number(req.body?.pricePeso || 0) * 100);
  const salePriceCentavos = req.body?.salePricePeso ? Math.round(Number(req.body.salePricePeso) * 100) : null;
  const warrantyInfo = sanitizeText(req.body?.warrantyInfo, 160);
  const status = ['Active', 'Inactive', 'Out of Stock'].includes(req.body?.status) ? req.body.status : 'Active';
  const isFeatured = req.body?.isFeatured ? 1 : 0;
  const imageUrl = resolveSafeImageUrl(req.body?.imageUrl, '');
  const hasStockQty = req.body?.stockQty !== undefined && req.body?.stockQty !== null && req.body?.stockQty !== '';
  const parsedStockQty = hasStockQty ? Math.floor(Number(req.body.stockQty)) : null;

  if (!name || !sku || !brandId || categoryIds.length === 0 || priceCentavos <= 0) {
    return res.status(400).json({ error: 'Valid name, SKU, brand, at least one category, and positive price are required.' });
  }
  const catPlaceholders = categoryIds.map(() => '?').join(',');
  const validCats = db
    .prepare(`SELECT id FROM categories WHERE id IN (${catPlaceholders})`)
    .all(...categoryIds) as { id: number }[];
  if (validCats.length !== categoryIds.length) {
    return res.status(400).json({ error: 'Please select valid store categories.' });
  }
  const categoryId = categoryIds[0];
  if (hasStockQty && (parsedStockQty === null || !Number.isFinite(parsedStockQty) || parsedStockQty < 0)) {
    return res.status(400).json({ error: 'Stock quantity must be 0 or higher.' });
  }

  let existing = (
    Number.isInteger(pid) && pid > 0
      ? db.prepare('SELECT id FROM products WHERE id = ?').get(pid)
      : undefined
  ) as { id: number } | undefined;

  if (!existing) {
    existing = db.prepare('SELECT id FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1').get(sku) as
      | { id: number }
      | undefined;
  }

  const effectiveStatus =
    hasStockQty && parsedStockQty !== null
      ? parsedStockQty === 0 && status === 'Active'
        ? 'Out of Stock'
        : parsedStockQty > 0 && status === 'Out of Stock'
        ? 'Active'
        : status
      : status;

  let targetPid = existing?.id || 0;

  try {
    db.transaction(() => {
      if (targetPid > 0) {
        db.prepare(
          `UPDATE products SET sku = ?, name = ?, brand_id = ?, category_id = ?, model = ?, description = ?,
           price_centavos = ?, sale_price_centavos = ?, warranty_info = ?, status = ?, is_featured = ?,
           updated_at = datetime('now') WHERE id = ?`
        ).run(
          sku,
          name,
          brandId,
          categoryId,
          model,
          description,
          priceCentavos,
          salePriceCentavos,
          warrantyInfo,
          effectiveStatus,
          isFeatured,
          targetPid
        );
      } else {
        const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'product';
        const slug = `${slugBase}-${crypto.randomBytes(2).toString('hex')}`;
        const info = db
          .prepare(
            `INSERT INTO products (sku, name, slug, brand_id, category_id, model, description, price_centavos, sale_price_centavos, warranty_info, status, is_featured)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            sku,
            name,
            slug,
            brandId,
            categoryId,
            model,
            description,
            priceCentavos,
            salePriceCentavos,
            warrantyInfo,
            effectiveStatus,
            isFeatured
          );
        targetPid = Number(info.lastInsertRowid);
      }

      db.prepare('DELETE FROM product_categories WHERE product_id = ?').run(targetPid);
      const insertProdCat = db.prepare(
        'INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)'
      );
      for (const cid of categoryIds) {
        insertProdCat.run(targetPid, cid);
      }

      if (hasStockQty && parsedStockQty !== null) {
        const inv = db
          .prepare('SELECT stock_qty FROM inventory WHERE product_id = ?')
          .get(targetPid) as { stock_qty: number } | undefined;
        if (!inv) {
          db.prepare('INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)').run(
            targetPid,
            parsedStockQty
          );
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
             VALUES (?, 0, ?, ?, 'Direct Stock Update', ?)`
          ).run(targetPid, parsedStockQty, parsedStockQty, req.authUser!.id);
        } else if (inv.stock_qty !== parsedStockQty) {
          db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
            parsedStockQty,
            targetPid
          );
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
             VALUES (?, ?, ?, ?, 'Direct Stock Update', ?)`
          ).run(targetPid, inv.stock_qty, parsedStockQty, parsedStockQty - inv.stock_qty, req.authUser!.id);
        }
      }

      if (imageUrl) {
        const upd = db
          .prepare('UPDATE product_images SET image_url = ?, alt_text = ? WHERE product_id = ? AND is_primary = 1')
          .run(imageUrl, name, targetPid);
        if (upd.changes === 0) {
          const existingImg = db
            .prepare('SELECT id FROM product_images WHERE product_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1')
            .get(targetPid) as { id: number } | undefined;
          if (existingImg) {
            db.prepare('UPDATE product_images SET image_url = ?, alt_text = ?, is_primary = 1 WHERE id = ?').run(
              imageUrl,
              name,
              existingImg.id
            );
          } else {
            db.prepare(
              'INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)'
            ).run(targetPid, imageUrl, name);
          }
        }
      }
    })();

    checkpointDatabase();
    logAudit(req, 'UPDATE_PRODUCT', 'products', String(targetPid), {
      sku,
      status: effectiveStatus,
      stockQty: parsedStockQty,
      imageUpdated: Boolean(imageUrl),
    });
    emitLiveSync(['products', 'inventory'], { source: 'admin', productId: targetPid });
    res.json({ id: targetPid, sku, message: 'Product updated.', imageUrl });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update product.' });
  }
});

adminRouter.patch('/products/:id/featured', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const pid = Number(req.params.id);
  const skuInput = sanitizeText(req.body?.sku, 60).toUpperCase();
  const isFeatured = req.body?.isFeatured ? 1 : 0;

  let existing = (
    Number.isInteger(pid) && pid > 0
      ? db.prepare('SELECT id, sku FROM products WHERE id = ?').get(pid)
      : undefined
  ) as { id: number; sku: string } | undefined;

  if (!existing && skuInput) {
    existing = db.prepare('SELECT id, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1').get(skuInput) as
      | { id: number; sku: string }
      | undefined;
  }

  if (!existing) {
    return res.status(404).json({ error: 'Product not found.' });
  }

  db.prepare(`UPDATE products SET is_featured = ?, updated_at = datetime('now') WHERE id = ?`).run(
    isFeatured,
    existing.id
  );
  checkpointDatabase();
  logAudit(req, 'UPDATE_PRODUCT_FEATURED', 'products', String(existing.id), {
    sku: existing.sku,
    isFeatured: Boolean(isFeatured),
  });
  emitLiveSync(['products'], { source: 'admin', productId: existing.id });
  res.json({
    id: existing.id,
    sku: existing.sku,
    isFeatured: Boolean(isFeatured),
    message: isFeatured ? 'Product marked as Featured.' : 'Product removed from Featured.',
  });
});

adminRouter.post('/products/restore', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const rawItems: unknown[] = Array.isArray(req.body?.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.json({ restoredCount: 0, healedCount: 0 });
  }

  const defaultBrand = db.prepare('SELECT id FROM brands ORDER BY id ASC LIMIT 1').get() as
    | { id: number }
    | undefined;
  const defaultCategory = db.prepare('SELECT id FROM categories ORDER BY display_order ASC, id ASC LIMIT 1').get() as
    | { id: number }
    | undefined;
  const fallbackBrandId = defaultBrand?.id || 1;
  const fallbackCategoryId = defaultCategory?.id || 1;

  const isLocalUploadMissing = (imgUrl: string | null | undefined): boolean => {
    const clean = String(imgUrl || '').trim();
    if (!clean) return true;
    if (!clean.startsWith('/uploads/products/')) return false;
    const fileName = clean.slice('/uploads/products/'.length);
    if (!/^[A-Za-z0-9._-]+$/.test(fileName)) return true;
    const diskPath = path.join(getUploadsRootDir(), 'products', fileName);
    if (fs.existsSync(diskPath)) return false;
    const inDb = db
      .prepare('SELECT 1 FROM uploaded_assets WHERE filename = ? LIMIT 1')
      .get(fileName);
    return !inDb;
  };

  let restoredCount = 0;
  let healedCount = 0;

  db.transaction(() => {
    for (const raw of rawItems.slice(0, 150)) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const sku = sanitizeText(item.sku, 60).toUpperCase();
      const name = sanitizeText(item.name, 160);
      if (!sku || !name) continue;

      const candidateImage = resolveSafeImageUrl(item.primaryImageUrl ?? item.imageUrl, '');
      const requestedId = Number(item.id ?? item.productId);
      const existing = (
        Number.isInteger(requestedId) && requestedId > 0
          ? db.prepare('SELECT id, sku FROM products WHERE id = ? OR UPPER(sku) = UPPER(?) LIMIT 1').get(requestedId, sku)
          : db.prepare('SELECT id, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1').get(sku)
      ) as { id: number; sku: string } | undefined;

      if (existing) {
        if (item.syncStock === true) {
          const targetStock = Math.max(0, Math.round(Number(item.stockQty ?? item.stock_qty ?? 0)));
          const statusRaw = String(item.status || (targetStock <= 0 ? 'Out of Stock' : 'Active'));
          const targetStatus = ['Active', 'Inactive', 'Out of Stock'].includes(statusRaw)
            ? statusRaw
            : targetStock <= 0
            ? 'Out of Stock'
            : 'Active';
          const curInv = db
            .prepare('SELECT stock_qty FROM inventory WHERE product_id = ?')
            .get(existing.id) as { stock_qty: number } | undefined;
          const nowIso = new Date().toISOString();
          if (curInv && curInv.stock_qty !== targetStock) {
            db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?').run(
              targetStock,
              nowIso,
              existing.id
            );
            healedCount += 1;
          }
          const targetFeatured = item.isFeatured || item.is_featured === 1 ? 1 : 0;

          const curProd = db
            .prepare(
              'SELECT name, brand_id, category_id, model, description, warranty_info, price_centavos, sale_price_centavos, status, is_featured FROM products WHERE id = ?'
            )
            .get(existing.id) as
            | {
                name: string;
                brand_id: number;
                category_id: number;
                model: string;
                description: string;
                warranty_info: string;
                price_centavos: number;
                sale_price_centavos: number | null;
                status: string;
                is_featured: number;
              }
            | undefined;

          if (curProd) {
            const reqBrandId = Number(item.brandId ?? item.brand_id);
            const brandValid =
              Number.isInteger(reqBrandId) &&
              reqBrandId > 0 &&
              Boolean(db.prepare('SELECT id FROM brands WHERE id = ?').get(reqBrandId));
            const nextBrandId = brandValid ? reqBrandId : curProd.brand_id;

            const parsedCats = parseCategoryIds({
              categoryId: item.categoryId ?? item.category_id,
              categoryIds: item.categoryIds ?? item.category_ids,
            }).filter((cid) => Boolean(db.prepare('SELECT id FROM categories WHERE id = ?').get(cid)));
            const nextCategoryId = parsedCats.length > 0 ? parsedCats[0] : curProd.category_id;

            const nextPriceRaw = Number(item.priceCentavos ?? item.price_centavos ?? 0);
            const nextPrice =
              Number.isFinite(nextPriceRaw) && nextPriceRaw >= 100
                ? Math.round(nextPriceRaw)
                : curProd.price_centavos;
            const nextSaleRaw = item.salePriceCentavos ?? item.sale_price_centavos;
            const nextSalePrice =
              nextSaleRaw !== undefined
                ? nextSaleRaw !== null && Number(nextSaleRaw) > 0
                  ? Math.round(Number(nextSaleRaw))
                  : null
                : curProd.sale_price_centavos;

            const nextModel =
              item.model !== undefined ? sanitizeText(item.model, 100) : curProd.model;
            const nextDesc =
              item.description !== undefined ? sanitizeText(item.description, 2000) : curProd.description;
            const rawWarranty = item.warrantyInfo ?? item.warranty_info;
            const nextWarranty =
              rawWarranty !== undefined
                ? sanitizeText(rawWarranty, 160) || curProd.warranty_info
                : curProd.warranty_info;

            if (
              curProd.name !== name ||
              curProd.brand_id !== nextBrandId ||
              curProd.category_id !== nextCategoryId ||
              curProd.model !== nextModel ||
              curProd.description !== nextDesc ||
              curProd.warranty_info !== nextWarranty ||
              curProd.price_centavos !== nextPrice ||
              curProd.sale_price_centavos !== nextSalePrice ||
              curProd.status !== targetStatus ||
              curProd.is_featured !== targetFeatured
            ) {
              db.prepare(
                `UPDATE products
                 SET name = ?, brand_id = ?, category_id = ?, model = ?, description = ?,
                     warranty_info = ?, price_centavos = ?, sale_price_centavos = ?,
                     status = ?, is_featured = ?, updated_at = ?
                 WHERE id = ?`
              ).run(
                name,
                nextBrandId,
                nextCategoryId,
                nextModel,
                nextDesc,
                nextWarranty,
                nextPrice,
                nextSalePrice,
                targetStatus,
                targetFeatured,
                nowIso,
                existing.id
              );
              healedCount += 1;
            }

            if (parsedCats.length > 0) {
              const curCatRows = db
                .prepare('SELECT category_id FROM product_categories WHERE product_id = ? ORDER BY category_id ASC')
                .all(existing.id) as { category_id: number }[];
              const curCatSet = curCatRows.map((r) => r.category_id).join(',');
              const nextCatSet = [...new Set(parsedCats)].sort((a, b) => a - b).join(',');
              if (curCatSet !== nextCatSet) {
                db.prepare('DELETE FROM product_categories WHERE product_id = ?').run(existing.id);
                const insCat = db.prepare(
                  'INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)'
                );
                for (const cid of parsedCats) {
                  insCat.run(existing.id, cid);
                }
                healedCount += 1;
              }
            }
          }
        }
        if (candidateImage) {
          const curImg = db
            .prepare('SELECT id, image_url FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1')
            .get(existing.id) as { id: number; image_url: string } | undefined;
          if (!curImg) {
            db.prepare(
              'INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)'
            ).run(existing.id, candidateImage, name);
            healedCount += 1;
          } else if (
            (item.syncStock === true && curImg.image_url !== candidateImage && !candidateImage.startsWith('/uploads/')) ||
            (isLocalUploadMissing(curImg.image_url) && curImg.image_url !== candidateImage)
          ) {
            db.prepare('UPDATE product_images SET image_url = ?, alt_text = ?, is_primary = 1 WHERE id = ?').run(
              candidateImage,
              name,
              curImg.id
            );
            healedCount += 1;
          }
        }
        continue;
      }

      const requestedBrandId = Number(item.brandId ?? item.brand_id);
      const brandExists =
        Number.isInteger(requestedBrandId) && requestedBrandId > 0
          ? db.prepare('SELECT id FROM brands WHERE id = ?').get(requestedBrandId)
          : null;
      const brandId = brandExists ? requestedBrandId : fallbackBrandId;

      const parsedCats = parseCategoryIds({
        categoryId: item.categoryId ?? item.category_id,
        categoryIds: item.categoryIds ?? item.category_ids,
      }).filter((cid) => Boolean(db.prepare('SELECT id FROM categories WHERE id = ?').get(cid)));
      const effectiveCatIds = parsedCats.length > 0 ? parsedCats : [fallbackCategoryId];
      const categoryId = effectiveCatIds[0];

      const priceCentavos = Math.max(100, Math.round(Number(item.priceCentavos ?? item.price_centavos ?? 0)));
      const saleRaw = item.salePriceCentavos ?? item.sale_price_centavos;
      const salePriceCentavos =
        saleRaw !== null && saleRaw !== undefined && Number(saleRaw) > 0
          ? Math.round(Number(saleRaw))
          : null;
      const stockQty = Math.max(0, Math.round(Number(item.stockQty ?? item.stock_qty ?? 0)));
      const statusRaw = String(item.status || 'Active');
      const status = ['Active', 'Inactive', 'Out of Stock'].includes(statusRaw) ? statusRaw : 'Active';
      const isFeatured = item.isFeatured || item.is_featured === 1 ? 1 : 0;
      const model = sanitizeText(item.model, 100);
      const description = sanitizeText(item.description, 2000);
      const warrantyInfo = sanitizeText(item.warrantyInfo ?? item.warranty_info, 160) || '1 Year Local Warranty';

      const baseSlug =
        sanitizeText(item.slug, 140)
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '') ||
        `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;
      let slug = baseSlug;
      let suffix = 1;
      while (db.prepare('SELECT id FROM products WHERE slug = ?').get(slug)) {
        slug = `${baseSlug.slice(0, 120)}-${suffix++}`;
      }

      const info = db
        .prepare(
          `INSERT INTO products (
             sku, name, slug, brand_id, category_id, model, description,
             specs_json, price_centavos, sale_price_centavos, warranty_info,
             status, is_featured, is_new_arrival
           ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, 1)`
        )
        .run(
          sku,
          name,
          slug,
          brandId,
          categoryId,
          model,
          description,
          priceCentavos,
          salePriceCentavos,
          warrantyInfo,
          status,
          isFeatured
        );
      const newId = Number(info.lastInsertRowid);
      const insertCat = db.prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)');
      for (const cid of effectiveCatIds) {
        insertCat.run(newId, cid);
      }
      db.prepare('INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)').run(
        newId,
        candidateImage || '/src/assets/images/pc_chassis_airflow_1796350821547.jpg',
        name
      );
      db.prepare('INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)').run(
        newId,
        stockQty
      );
      restoredCount += 1;
    }
  })();

  if (restoredCount > 0 || healedCount > 0) {
    checkpointDatabase();
    emitLiveSync(['products', 'inventory'], { source: 'admin' });
  }
  res.json({ restoredCount, healedCount });
});

// Upload product photo or QR image from Admin local files
adminRouter.post('/upload-image', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif)(?:;charset=[^;]+)?;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return res.status(400).json({
      error: 'Invalid image format. Please upload a PNG, JPG, WEBP, or GIF file.',
    });
  }

  const rawExt = match[1].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const mimeType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  const cleanedBase64 = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(cleanedBase64, 'base64');
  const maxBytes = 5 * 1024 * 1024;
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return res.status(400).json({
      error: 'Image file size must be under 5 MB.',
    });
  }

  const inlineDataUrl = `data:${mimeType};base64,${cleanedBase64}`;
  const fileName = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  const useInline = IS_VERCEL || inlineDataUrl.length <= 450_000;

  if (!IS_VERCEL) {
    try {
      const uploadDir = path.join(getUploadsRootDir(), 'products');
      fs.mkdirSync(uploadDir, { recursive: true });
      const resolvedPath = path.resolve(uploadDir, fileName);
      if (!resolvedPath.startsWith(uploadDir + path.sep)) {
        return res.status(400).json({ error: 'Invalid upload destination.' });
      }
      fs.writeFileSync(resolvedPath, buffer);
    } catch {
      // Ignore filesystem write issues when inlineDataUrl is returned
    }
  }

  if (!useInline || !IS_VERCEL) {
    db.prepare(
      'INSERT OR REPLACE INTO uploaded_assets (filename, mime_type, data) VALUES (?, ?, ?)'
    ).run(fileName, mimeType, buffer);
    checkpointDatabase();
  }

  const imageUrl = useInline ? inlineDataUrl : `/uploads/products/${fileName}`;
  logAudit(req, 'UPLOAD_PRODUCT_IMAGE', 'product_images', fileName, {
    bytes: buffer.length,
    inline: useInline,
  });
  res.status(201).json({ imageUrl });
});

adminRouter.delete('/products/:id', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const pid = Number(req.params.id);
  const existing = db.prepare('SELECT id, sku, slug FROM products WHERE id = ?').get(pid) as
    | { id: number; sku: string; slug: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Product not found.' });
  }
  const hasOrderItems = db.prepare('SELECT id FROM order_items WHERE product_id = ? LIMIT 1').get(pid);
  if (hasOrderItems) {
    // Archive safely instead of breaking historical order FK
    db.prepare("UPDATE products SET status = 'Inactive', updated_at = datetime('now') WHERE id = ?").run(pid);
    checkpointDatabase();
    logAudit(req, 'ARCHIVE_PRODUCT', 'products', String(pid));
    emitLiveSync(['products', 'inventory'], { source: 'admin', productId: pid });
    return res.json({
      id: pid,
      sku: existing.sku,
      archived: true,
      message: 'Product had historical orders and was marked Inactive.',
    });
  }
  db.prepare('DELETE FROM products WHERE id = ?').run(pid);
  checkpointDatabase();
  logAudit(req, 'DELETE_PRODUCT', 'products', String(pid));
  emitLiveSync(['products', 'inventory'], { source: 'admin', productId: pid });
  res.json({ id: pid, sku: existing.sku, archived: false, message: 'Product deleted.' });
});

adminRouter.post('/brands', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const name = sanitizeText(req.body?.name, 80);
  const country = sanitizeText(req.body?.country, 60);
  if (!name) return res.status(400).json({ error: 'Brand name required.' });
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  try {
    const info = db.prepare('INSERT INTO brands (name, slug, country) VALUES (?, ?, ?)').run(name, slug, country);
    logAudit(req, 'CREATE_BRAND', 'brands', String(info.lastInsertRowid), { name });
    emitLiveSync(['products'], { source: 'admin' });
    res.status(201).json({ id: Number(info.lastInsertRowid), name, slug });
  } catch {
    res.status(409).json({ error: 'Brand already exists.' });
  }
});

const OFFICIAL_CATEGORY_GROUPS = [
  'LAPTOPS',
  'DESKTOP',
  'PARTS & OTHERS',
  'MONITORS & ACCESSORIES',
] as const;

adminRouter.get('/categories', requirePermission('products.manage'), (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, COUNT(DISTINCT pc.product_id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       GROUP BY c.id
       ORDER BY c.display_order ASC, c.id ASC`
    )
    .all();
  res.json(rows);
});

adminRouter.post('/categories', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const name = sanitizeText(req.body?.name, 80);
  const parentGroup = sanitizeText(req.body?.parentGroup, 60).toUpperCase();
  if (!name) {
    return res.status(400).json({ error: 'Category name is required.' });
  }
  if (!OFFICIAL_CATEGORY_GROUPS.includes(parentGroup as (typeof OFFICIAL_CATEGORY_GROUPS)[number])) {
    return res.status(400).json({ error: 'Please select a valid category group.' });
  }

  const dup = db
    .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND parent_group = ?')
    .get(name, parentGroup);
  if (dup) {
    return res.status(409).json({ error: 'Category already exists in this group.' });
  }

  const baseSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'category';
  let slug = baseSlug;
  let suffix = 1;
  while (db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug)) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const maxOrderRow = db
    .prepare('SELECT COALESCE(MAX(display_order), 0) as maxOrder FROM categories WHERE parent_group = ?')
    .get(parentGroup) as { maxOrder: number };
  const nextOrder = Number(maxOrderRow?.maxOrder || 0) + 1;

  const info = db
    .prepare('INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)')
    .run(parentGroup, name, slug, nextOrder);
  const newId = Number(info.lastInsertRowid);

  logAudit(req, 'CREATE_CATEGORY', 'categories', String(newId), { name, parentGroup });
  emitLiveSync(['products'], { source: 'admin' });
  res.status(201).json({
    id: newId,
    parent_group: parentGroup,
    name,
    slug,
    display_order: nextOrder,
    product_count: 0,
  });
});

adminRouter.put('/categories/:id', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const cid = Number(req.params.id);
  const name = sanitizeText(req.body?.name, 80);
  const parentGroup = sanitizeText(req.body?.parentGroup, 60).toUpperCase();
  if (!Number.isInteger(cid) || cid <= 0 || !name) {
    return res.status(400).json({ error: 'Valid category ID and name are required.' });
  }
  if (!OFFICIAL_CATEGORY_GROUPS.includes(parentGroup as (typeof OFFICIAL_CATEGORY_GROUPS)[number])) {
    return res.status(400).json({ error: 'Please select a valid category group.' });
  }

  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(cid);
  if (!existing) {
    return res.status(404).json({ error: 'Category not found.' });
  }

  const dup = db
    .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND parent_group = ? AND id != ?')
    .get(name, parentGroup, cid);
  if (dup) {
    return res.status(409).json({ error: 'Another category with this name already exists in this group.' });
  }

  db.prepare('UPDATE categories SET parent_group = ?, name = ? WHERE id = ?').run(parentGroup, name, cid);
  logAudit(req, 'UPDATE_CATEGORY', 'categories', String(cid), { name, parentGroup });
  emitLiveSync(['products'], { source: 'admin' });

  const updated = db
    .prepare(
      `SELECT c.*, COUNT(DISTINCT pc.product_id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
    )
    .get(cid);
  res.json(updated);
});

adminRouter.delete('/categories/:id', requirePermission('products.manage'), (req: AuthedRequest, res) => {
  const cid = Number(req.params.id);
  if (!Number.isInteger(cid) || cid <= 0) {
    return res.status(400).json({ error: 'Invalid category ID.' });
  }
  const existing = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(cid) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Category not found.' });
  }
  const used = db
    .prepare(
      `SELECT COUNT(DISTINCT p_id) as cnt FROM (
         SELECT id as p_id FROM products WHERE category_id = ?
         UNION
         SELECT product_id as p_id FROM product_categories WHERE category_id = ?
       )`
    )
    .get(cid, cid) as { cnt: number };
  if (used.cnt > 0) {
    return res.status(400).json({
      error: `Cannot delete "${existing.name}" because ${used.cnt} product(s) still use it. Change their categories first.`,
    });
  }
  db.prepare('DELETE FROM categories WHERE id = ?').run(cid);
  logAudit(req, 'DELETE_CATEGORY', 'categories', String(cid), { name: existing.name });
  emitLiveSync(['products'], { source: 'admin' });
  res.json({ message: 'Category deleted.' });
});

// C. Inventory Management
adminRouter.get('/inventory', requirePermission('inventory.manage'), (_req, res) => {
  const stockList = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.slug, p.brand_id, p.category_id, p.model, p.description, p.warranty_info,
              p.price_centavos, p.sale_price_centavos, p.status, p.is_featured,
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
       ORDER BY l.created_at DESC, l.id DESC LIMIT 60`
    )
    .all();

  res.json({ stockList, logs });
});

function resolveOrHydrateProductForInventory(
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
      const fbImg = resolveSafeImageUrl(fallbackProduct.primary_image ?? fallbackProduct.primaryImageUrl, '');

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

adminRouter.post('/inventory/adjust', requirePermission('inventory.manage'), (req: AuthedRequest, res) => {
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
    return res.status(400).json({ error: 'Invalid inventory adjustment parameters.' });
  }

  try {
    const result = db.transaction(() => {
      const target = resolveOrHydrateProductForInventory(rawProductId, rawSku, fallbackProduct);
      if (!target) throw new Error('Product inventory record not found.');

      let nextStock = target.stock_qty;
      if (actionType === 'in') nextStock = target.stock_qty + qty;
      else if (actionType === 'out') nextStock = target.stock_qty - qty;
      else nextStock = qty;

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

      if (nextStock <= target.low_stock_threshold) {
        db.prepare(
          `INSERT INTO notifications (target_audience, title, message, type, link_url)
           VALUES ('admin', ?, ?, 'warning', '/admin?tab=inventory')`
        ).run(
          nextStock === 0 ? 'Out of Stock Alert' : 'Low Stock Alert',
          `${target.name} stock adjusted to ${nextStock} units.`
        );
      }

      return { productId: target.id, sku: target.sku, previousStock: target.stock_qty, newStock: nextStock };
    })();

    checkpointDatabase();
    logAudit(req, 'ADJUST_INVENTORY', 'inventory', String(result.productId), { actionType, qty, ...result });
    emitLiveSync(['inventory', 'products'], { source: 'admin', productId: result.productId });
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Inventory adjustment failed.' });
  }
});

// D. Order Management
adminRouter.get('/orders', requirePermission('orders.manage'), (_req, res) => {
  const orders = db
    .prepare(
      `SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at,
              p.payment_method, p.transaction_ref, p.id as payment_id
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all() as Record<string, unknown>[];

  const items = db.prepare('SELECT * FROM order_items').all() as { order_id: number }[];
  const enriched = orders.map((o) => {
    const cLat =
      o.customer_lat !== null && o.customer_lat !== undefined && Number.isFinite(Number(o.customer_lat))
        ? Number(o.customer_lat)
        : null;
    const cLng =
      o.customer_lng !== null && o.customer_lng !== undefined && Number.isFinite(Number(o.customer_lng))
        ? Number(o.customer_lng)
        : null;
    return {
      ...o,
      landmark_label: detectAddressLandmark({
        shippingAddress: String(o.shipping_address || ''),
        city: String(o.city || ''),
        province: String(o.province || ''),
        postalCode: String(o.postal_code || ''),
        lat: cLat,
        lng: cLng,
      }),
      items: items.filter((i) => i.order_id === Number(o.id)),
    };
  });
  res.json(enriched);
});

function resolveOrHydrateOrderRecord(
  rawId: unknown,
  rawOrderNumber: unknown,
  fallbackOrder?: Record<string, unknown>
): { id: number; order_number: string; user_id: number | null; order_status: string; payment_status: string } | undefined {
  const oid = Number(rawId);
  const orderNum = sanitizeText(rawOrderNumber || fallbackOrder?.order_number || fallbackOrder?.orderNumber, 64).toUpperCase();

  let order = (
    Number.isInteger(oid) && oid > 0
      ? db.prepare('SELECT id, order_number, user_id, order_status, payment_status FROM orders WHERE id = ?').get(oid)
      : undefined
  ) as { id: number; order_number: string; user_id: number | null; order_status: string; payment_status: string } | undefined;

  if (!order && orderNum) {
    order = db
      .prepare('SELECT id, order_number, user_id, order_status, payment_status FROM orders WHERE UPPER(order_number) = UPPER(?) LIMIT 1')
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
    const ordStatus = [
      'Pending Payment',
      'Paid',
      'Processing',
      'Preparing Order',
      'Ready for Pickup',
      'Shipped',
      'Out for Delivery',
      'Delivered',
      'Cancelled',
      'Refunded',
    ].includes(ordStatusRaw)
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
      payment_status: payStatus,
    };
  }

  return order;
}

adminRouter.put('/orders/:id/status', requirePermission('orders.manage'), (req: AuthedRequest, res) => {
  const nextStatus = req.body?.orderStatus as OrderStatus;
  const allowed: OrderStatus[] = [
    'Pending Payment',
    'Paid',
    'Processing',
    'Preparing Order',
    'Ready for Pickup',
    'Shipped',
    'Out for Delivery',
    'Delivered',
    'Cancelled',
    'Refunded',
  ];
  if (!allowed.includes(nextStatus)) {
    return res.status(400).json({ error: 'Invalid order status.' });
  }

  const order = resolveOrHydrateOrderRecord(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === 'object' ? req.body.fallbackOrder : undefined
  );
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const oid = order.id;

  const now = new Date().toISOString();
  const restoredItems: Array<{
    productId: number;
    sku: string;
    name: string;
    previousStock: number;
    newStock: number;
    quantityChanged: number;
  }> = [];

  db.transaction(() => {
    // If cancelling an order whose stock was already deducted (Paid or COD/Cash), restore inventory safely once
    const hadStockDeduction = Boolean(
      db
        .prepare('SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1')
        .get(oid)
    );
    if (
      nextStatus === 'Cancelled' &&
      (order.payment_status === 'Paid' || hadStockDeduction) &&
      order.order_status !== 'Cancelled'
    ) {
      const items = db
        .prepare(
          `SELECT oi.product_id, oi.quantity, p.sku, p.name
           FROM order_items oi
           LEFT JOIN products p ON p.id = oi.product_id
           WHERE oi.order_id = ?`
        )
        .all(oid) as {
        product_id: number;
        quantity: number;
        sku: string | null;
        name: string | null;
      }[];
      for (const item of items) {
        const inv = db.prepare('SELECT stock_qty FROM inventory WHERE product_id = ?').get(item.product_id) as {
          stock_qty: number;
        } | undefined;
        if (!inv) continue;
        const restored = inv.stock_qty + item.quantity;
        db.prepare('UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?').run(
          restored,
          now,
          item.product_id
        );
        db.prepare("UPDATE products SET status = 'Active', updated_at = ? WHERE id = ? AND status = 'Out of Stock'").run(
          now,
          item.product_id
        );
        db.prepare(
          `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id, reference_order_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          item.product_id,
          inv.stock_qty,
          restored,
          item.quantity,
          `Order Cancelled (${order.order_number})`,
          req.authUser!.id,
          oid
        );
        if (item.sku) {
          restoredItems.push({
            productId: item.product_id,
            sku: item.sku,
            name: item.name || item.sku,
            previousStock: inv.stock_qty,
            newStock: restored,
            quantityChanged: item.quantity,
          });
        }
      }
    }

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

    if (order.user_id) {
      db.prepare(
        `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
         VALUES (?, 'customer', ?, ?, 'info', ?)`
      ).run(
        order.user_id,
        `Order ${nextStatus}`,
        `Order ${order.order_number} status updated to ${nextStatus}.`,
        `/track/${order.order_number}`
      );
    }
  })();

  checkpointDatabase();
  void sendPushNotification({
    audience: 'customer',
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Order ${nextStatus}`,
    body: `Order ${order.order_number} status updated to ${nextStatus}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-order-${order.order_number}`,
  });

  logAudit(req, 'UPDATE_ORDER_STATUS', 'orders', String(oid), {
    orderNumber: order.order_number,
    from: order.order_status,
    to: nextStatus,
  });
  emitLiveSync(
    nextStatus === 'Cancelled' ? ['orders', 'inventory', 'products'] : ['orders'],
    { source: 'admin', orderId: oid }
  );
  res.json({ message: `Order updated to ${nextStatus}.`, orderId: oid, restoredItems });
});

adminRouter.put('/orders/:id/shipping', requirePermission('orders.manage'), (req: AuthedRequest, res) => {
  const carrier = sanitizeText(req.body?.carrier, 80);
  const trackingNumber = sanitizeText(req.body?.trackingNumber, 120);
  const estimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 80);

  const order = resolveOrHydrateOrderRecord(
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
      : `Delivery details updated for order ${order.order_number}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-ship-${order.order_number}`,
  });

  logAudit(req, 'UPDATE_SHIPPING', 'shipping', String(oid), { carrier, trackingNumber });
  emitLiveSync(['orders'], { source: 'admin', orderId: oid });
  res.json({ message: 'Shipping tracking details updated.', orderId: oid });
});

function parseValidAdminCoord(latRaw: unknown, lngRaw: unknown): { lat: number; lng: number } | null {
  if (latRaw === undefined || latRaw === null || latRaw === '' || lngRaw === undefined || lngRaw === null || lngRaw === '') {
    return null;
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

adminRouter.put('/orders/:id/location', requirePermission('orders.manage'), (req: AuthedRequest, res) => {
  const order = resolveOrHydrateOrderRecord(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === 'object' ? req.body.fallbackOrder : undefined
  );
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const oid = order.id;

  const riderCoords = parseValidAdminCoord(req.body?.riderLat, req.body?.riderLng);
  const customerCoords = parseValidAdminCoord(req.body?.customerLat, req.body?.customerLng);
  const riderHeading =
    req.body?.riderHeading !== undefined && req.body?.riderHeading !== null && Number.isFinite(Number(req.body.riderHeading))
      ? Number(req.body.riderHeading)
      : null;
  const riderName = sanitizeText(req.body?.riderName, 100);
  const riderPhone = sanitizeText(req.body?.riderPhone, 40);
  const riderStatus = sanitizeText(req.body?.riderStatus, 80);
  const requestedOrderStatus = req.body?.orderStatus as OrderStatus | undefined;

  if (!riderCoords && !customerCoords && !riderStatus && !riderName && !requestedOrderStatus) {
    return res.status(400).json({ error: 'Provide valid GPS coordinates, rider assignment, or delivery status.' });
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
  const nextRiderName = riderName || String(existingShip?.rider_name || '');
  const nextRiderPhone = riderPhone !== '' ? riderPhone : String(existingShip?.rider_phone || '');
  const nextRiderStatus = riderStatus || String(existingShip?.rider_status || 'Preparing Dispatch');
  const now = new Date().toISOString();

  const allowedOrderStatuses: OrderStatus[] = [
    'Pending Payment',
    'Paid',
    'Processing',
    'Preparing Order',
    'Ready for Pickup',
    'Shipped',
    'Out for Delivery',
    'Delivered',
    'Cancelled',
  ];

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
      allowedOrderStatuses.includes(requestedOrderStatus) &&
      order.order_status !== requestedOrderStatus &&
      order.order_status !== 'Cancelled' &&
      order.order_status !== 'Refunded'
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
  logAudit(req, 'UPDATE_DELIVERY_LOCATION', 'shipping', String(oid), {
    orderNumber: order.order_number,
    riderName: nextRiderName,
    riderStatus: nextRiderStatus,
    riderLat: nextRiderLat,
    riderLng: nextRiderLng,
    customerLat: nextCustomerLat,
    customerLng: nextCustomerLng,
  });

  if (requestedOrderStatus && order.order_status !== requestedOrderStatus) {
    void sendPushNotification({
      audience: 'customer',
      userId: order.user_id,
      orderNumber: order.order_number,
      title: `Delivery Update (${order.order_number})`,
      body: nextRiderName
        ? `${nextRiderName} (${nextRiderStatus}) · Track your rider live.`
        : `Order ${order.order_number} is now ${requestedOrderStatus}.`,
      url: `/track/${order.order_number}`,
      tag: `dtb-track-${order.order_number}`,
    });
  }

  emitLiveSync(['orders'], { source: 'admin', orderId: oid });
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

// E. Payment Receiving & Management (Connected to PayMongo verification & refunds)
adminRouter.get('/payments', requirePermission('payments.view'), (_req, res) => {
  const transactions = db
    .prepare(
      `SELECT p.*, o.order_number, o.customer_name, o.customer_email, o.order_status
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all();

  const refunds = db
    .prepare(
      `SELECT r.*, o.order_number, u.full_name as processed_by_name
       FROM refunds r
       JOIN orders o ON o.id = r.order_id
       LEFT JOIN users u ON u.id = r.processed_by
       ORDER BY r.created_at DESC`
    )
    .all();

  const methodBreakdown = db
    .prepare(
      `SELECT payment_method,
              COUNT(*) as tx_count,
              COALESCE(SUM(CASE WHEN status = 'Paid' THEN amount_centavos ELSE 0 END), 0) as paid_centavos
       FROM payments
       GROUP BY payment_method`
    )
    .all();

  res.json({ transactions, refunds, methodBreakdown, paymongoConfigured: isPayMongoConfigured() });
});

// Trusted backend status check against PayMongo (never manually flips status blindly)
adminRouter.post('/payments/:id/verify', requirePermission('payments.verify'), async (req: AuthedRequest, res) => {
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
        rawMetadata: { verifiedByAdmin: req.authUser!.email },
      });
      if (!outcome.ok) {
        return res.status(400).json({ error: outcome.message });
      }
      logAudit(req, 'VERIFY_DIRECT_PAYMENT', 'payments', String(pid), {
        paymentMethod: payment.payment_method,
        orderNumber: payment.order_number,
      });
      emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'admin' });
      return res.json({
        providerStatus: 'paid',
        isSimulated: false,
        message: `${payment.payment_method} payment confirmed & marked Paid.`,
      });
    } catch (err: unknown) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to confirm direct payment.',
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
    logAudit(req, 'VERIFY_PAYMENT', 'payments', String(pid), {
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
    });
    emitLiveSync(['payments', 'orders', 'inventory', 'products'], { source: 'admin' });
    res.json({
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
      message: `Verified against ${verification.isSimulated ? 'Sandbox Gateway' : 'PayMongo API'}: ${verification.providerStatus}`,
    });
  } catch (err: unknown) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'PayMongo verification failed.' });
  }
});

adminRouter.post('/payments/:id/refund', requirePermission('payments.refund'), async (req: AuthedRequest, res) => {
  const pid = Number(req.params.id);
  const reason = sanitizeText(req.body?.reason, 240) || 'Customer requested refund';
  const amountCentavosInput = req.body?.amountPeso ? Math.round(Number(req.body.amountPeso) * 100) : null;

  const payment = db
    .prepare(
      `SELECT p.*, o.order_number, o.user_id
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`
    )
    .get(pid) as
    | {
        id: number;
        order_id: number;
        order_number: string;
        user_id: number | null;
        payment_intent_id: string | null;
        amount_centavos: number;
        status: string;
        is_simulated: number;
      }
    | undefined;

  if (!payment) return res.status(404).json({ error: 'Payment not found.' });
  if (payment.status !== 'Paid' && payment.status !== 'Partially Refunded') {
    return res.status(400).json({ error: 'Only Paid or Partially Refunded transactions are eligible for refund.' });
  }

  const alreadyRefunded = (
    db
      .prepare("SELECT COALESCE(SUM(amount_centavos), 0) as total FROM refunds WHERE payment_id = ? AND status = 'Succeeded'")
      .get(pid) as { total: number }
  ).total;

  const remaining = payment.amount_centavos - alreadyRefunded;
  const refundAmount = amountCentavosInput ? Math.min(remaining, amountCentavosInput) : remaining;
  if (refundAmount <= 0) {
    return res.status(400).json({ error: 'No refundable balance remains on this transaction.' });
  }

  try {
    const gatewayRefund = await processPayMongoRefund({
      paymentId: payment.payment_intent_id,
      amountCentavos: refundAmount,
      reason,
      isSimulated: Boolean(payment.is_simulated),
    });

    const isFullRefund = alreadyRefunded + refundAmount >= payment.amount_centavos;
    const nextPayStatus = isFullRefund ? 'Refunded' : 'Partially Refunded';

    db.transaction(() => {
      db.prepare(
        `INSERT INTO refunds (payment_id, order_id, refund_ref, amount_centavos, reason, status, processed_by, is_simulated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        payment.id,
        payment.order_id,
        gatewayRefund.refundRef,
        refundAmount,
        reason,
        gatewayRefund.status,
        req.authUser!.id,
        gatewayRefund.isSimulated ? 1 : 0
      );

      db.prepare("UPDATE payments SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
        nextPayStatus,
        payment.id
      );
      db.prepare(
        `UPDATE orders SET payment_status = ?, order_status = CASE WHEN ? = 'Refunded' THEN 'Refunded' ELSE order_status END,
         updated_at = datetime('now') WHERE id = ?`
      ).run(nextPayStatus, nextPayStatus, payment.order_id);

      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Refund Processed', ?, 'info', ?)`
        ).run(
          payment.user_id,
          `A refund of ₱${(refundAmount / 100).toLocaleString('en-PH', { minimumFractionDigits: 2 })} for order ${payment.order_number} has been issued (${gatewayRefund.refundRef}).`,
          `/track/${payment.order_number}`
        );
      }
    })();

    logAudit(req, 'PROCESS_REFUND', 'payments', String(pid), {
      refundRef: gatewayRefund.refundRef,
      refundAmount,
      reason,
    });
    emitLiveSync(['payments', 'orders'], { source: 'admin' });
    res.json({ message: 'Refund processed.', refundRef: gatewayRefund.refundRef, status: nextPayStatus });
  } catch (err: unknown) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Refund processing failed.' });
  }
});

// F. Customer Management
adminRouter.get('/customers', requirePermission('customers.manage'), (_req, res) => {
  const customers = db
    .prepare(
      `SELECT u.id, u.email, u.full_name, u.phone, u.email_verified, u.status, u.created_at,
              COUNT(DISTINCT o.id) as order_count,
              COALESCE(SUM(CASE WHEN o.payment_status = 'Paid' THEN o.total_centavos ELSE 0 END), 0) as total_spent_centavos
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id AND ur.role = 'Customer'
       LEFT JOIN orders o ON o.user_id = u.id
       GROUP BY u.id
       ORDER BY u.created_at DESC`
    )
    .all();
  res.json(customers);
});

adminRouter.get('/customers/:id/history', requirePermission('customers.manage'), (req, res) => {
  const uid = Number(req.params.id);
  const customer = db
    .prepare('SELECT id, email, full_name, phone, email_verified, status, created_at FROM users WHERE id = ?')
    .get(uid);
  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(uid);
  const payments = db
    .prepare(
      `SELECT p.*, o.order_number FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE o.user_id = ? ORDER BY p.created_at DESC`
    )
    .all(uid);
  res.json({ customer, orders, payments });
});

adminRouter.put('/customers/:id/status', requirePermission('customers.manage'), (req: AuthedRequest, res) => {
  const uid = Number(req.params.id);
  const status = req.body?.status === 'suspended' ? 'suspended' : 'active';
  db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, uid);
  logAudit(req, 'UPDATE_CUSTOMER_STATUS', 'users', String(uid), { status });
  res.json({ message: `Customer account marked ${status}.` });
});

// G. Promotions & Coupons Management
adminRouter.get('/promotions', requirePermission('promotions.manage'), (_req, res) => {
  const promotions = db.prepare('SELECT * FROM promotions ORDER BY id DESC').all();
  const coupons = db.prepare('SELECT * FROM coupons ORDER BY id DESC').all();
  res.json({ promotions, coupons });
});

adminRouter.post('/promotions', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const title = sanitizeText(req.body?.title, 120);
  const subtitle = sanitizeText(req.body?.subtitle, 240);
  const badgeText = sanitizeText(req.body?.badgeText, 40) || 'Offer';
  const discountPercent = Math.max(0, Math.min(90, Number(req.body?.discountPercent) || 0));
  const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase() || null;
  const endsAt = sanitizeText(req.body?.endsAt, 40) || '2027-12-31T23:59:59Z';

  if (!title) return res.status(400).json({ error: 'Promotion title required.' });

  const info = db
    .prepare(
      `INSERT INTO promotions (title, subtitle, badge_text, discount_percent, coupon_code, starts_at, ends_at, is_active)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?, 1)`
    )
    .run(title, subtitle, badgeText, discountPercent, couponCode, endsAt);

  logAudit(req, 'CREATE_PROMOTION', 'promotions', String(info.lastInsertRowid), { title });
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

adminRouter.put('/promotions/:id/toggle', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE promotions SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(id);
  logAudit(req, 'TOGGLE_PROMOTION', 'promotions', String(id));
  res.json({ ok: true });
});

adminRouter.delete('/promotions/:id', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM promotions WHERE id = ?').run(id);
  logAudit(req, 'DELETE_PROMOTION', 'promotions', String(id));
  res.json({ ok: true });
});

adminRouter.post('/coupons', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const discountType = req.body?.discountType === 'percentage' ? 'percentage' : 'fixed';
  const rawVal = Number(req.body?.discountValue) || 0;
  const discountValue = discountType === 'fixed' ? Math.round(rawVal * 100) : Math.min(90, Math.round(rawVal));
  const minOrderCentavos = Math.round((Number(req.body?.minOrderPeso) || 0) * 100);
  const maxUses = Math.max(1, Number(req.body?.maxUses) || 100);
  const expiresAt = sanitizeText(req.body?.expiresAt, 40) || '2027-12-31T23:59:59Z';

  if (!code || discountValue <= 0) {
    return res.status(400).json({ error: 'Valid code and discount value required.' });
  }
  try {
    const info = db
      .prepare(
        `INSERT INTO coupons (code, discount_type, discount_value, min_order_centavos, max_uses, expires_at, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      )
      .run(code, discountType, discountValue, minOrderCentavos, maxUses, expiresAt);
    logAudit(req, 'CREATE_COUPON', 'coupons', String(info.lastInsertRowid), { code });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(409).json({ error: 'Coupon code already exists.' });
  }
});

adminRouter.put('/coupons/:id/toggle', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE coupons SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(id);
  logAudit(req, 'TOGGLE_COUPON', 'coupons', String(id));
  res.json({ ok: true });
});

adminRouter.delete('/coupons/:id', requirePermission('promotions.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM coupons WHERE id = ?').run(id);
  logAudit(req, 'DELETE_COUPON', 'coupons', String(id));
  res.json({ ok: true });
});

// H. Reports & Analytics Data
adminRouter.get('/reports', requirePermission('reports.export'), (req, res) => {
  const type = sanitizeText(req.query.type, 40) || 'daily';

  let rows: Record<string, unknown>[] = [];
  if (type === 'daily' || type === 'weekly' || type === 'monthly' || type === 'annual') {
    const fmt =
      type === 'daily'
        ? '%Y-%m-%d'
        : type === 'weekly'
        ? '%Y-W%W'
        : type === 'monthly'
        ? '%Y-%m'
        : '%Y';
    rows = db
      .prepare(
        `SELECT strftime('${fmt}', created_at) as Period,
                COUNT(*) as Orders,
                SUM(CASE WHEN payment_status = 'Paid' THEN 1 ELSE 0 END) as Paid_Orders,
                ROUND(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END) / 100.0, 2) as Revenue_PHP
         FROM orders GROUP BY strftime('${fmt}', created_at) ORDER BY Period DESC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'product_sales') {
    rows = db
      .prepare(
        `SELECT oi.sku as SKU, oi.product_name as Product, SUM(oi.quantity) as Units_Sold,
                ROUND(SUM(oi.line_total_centavos) / 100.0, 2) as Revenue_PHP
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.payment_status = 'Paid'
         GROUP BY oi.product_id ORDER BY Units_Sold DESC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'inventory') {
    rows = db
      .prepare(
        `SELECT p.sku as SKU, p.name as Product, c.name as Category, i.stock_qty as Stock,
                i.low_stock_threshold as Alert_Threshold, p.status as Status
         FROM inventory i JOIN products p ON p.id = i.product_id JOIN categories c ON c.id = p.category_id
         ORDER BY i.stock_qty ASC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'customer_purchases') {
    rows = db
      .prepare(
        `SELECT customer_name as Customer, customer_email as Email, COUNT(*) as Orders,
                ROUND(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END) / 100.0, 2) as Total_Spent_PHP
         FROM orders GROUP BY customer_email ORDER BY Total_Spent_PHP DESC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'payments') {
    rows = db
      .prepare(
        `SELECT p.transaction_ref as Transaction_Ref, o.order_number as Order_No, o.customer_name as Customer,
                p.payment_method as Method, ROUND(p.amount_centavos / 100.0, 2) as Amount_PHP,
                p.status as Status, CASE WHEN p.is_simulated = 1 THEN 'Simulated' ELSE 'Live' END as Mode, p.created_at as Date
         FROM payments p JOIN orders o ON o.id = p.order_id ORDER BY p.created_at DESC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'orders') {
    rows = db
      .prepare(
        `SELECT order_number as Order_No, customer_name as Customer, ROUND(total_centavos / 100.0, 2) as Total_PHP,
                payment_status as Payment_Status, order_status as Order_Status, created_at as Date
         FROM orders ORDER BY created_at DESC`
      )
      .all() as Record<string, unknown>[];
  } else if (type === 'refunds') {
    rows = db
      .prepare(
        `SELECT r.refund_ref as Refund_Ref, o.order_number as Order_No,
                ROUND(r.amount_centavos / 100.0, 2) as Amount_PHP, r.reason as Reason, r.status as Status, r.created_at as Date
         FROM refunds r JOIN orders o ON o.id = r.order_id ORDER BY r.created_at DESC`
      )
      .all() as Record<string, unknown>[];
  }

  res.json({ type, rows });
});

// I. Single-Admin Account Control & Staff Team Management
function queryStaffMembersWithSnapshots() {
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.full_name, u.status, u.gmail_connected, u.google_uid, u.password_hash, u.created_at, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
       ORDER BY u.id DESC`
    )
    .all() as {
    id: number;
    email: string;
    username: string | null;
    full_name: string;
    status: string;
    gmail_connected: number;
    google_uid: string | null;
    password_hash: string;
    created_at: string;
    role: string;
  }[];

  return rows.map(({ password_hash, ...rest }) => ({
    ...rest,
    staffSnapshot: buildSignedStaffSnapshotForRow({ ...rest, password_hash }),
  }));
}

adminRouter.get('/staff', requirePermission('staff.manage'), (_req, res) => {
  const staff = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.full_name, u.status, u.gmail_connected, u.created_at, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE ur.role IN ('Super Admin', 'Admin')
       ORDER BY u.id ASC
       LIMIT 1`
    )
    .all();

  const staffMembers = queryStaffMembersWithSnapshots();

  const permissionsMatrix = db
    .prepare(
      `SELECT role, permission, description
       FROM role_permissions
       WHERE role IN ('Super Admin', 'Staff')
       ORDER BY role, permission`
    )
    .all();

  res.json({ staff, staffMembers, permissionsMatrix, singleAdminOnly: true });
});

adminRouter.post('/staff-members', requirePermission('staff.manage'), async (req: AuthedRequest, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const username = sanitizeText(req.body?.username, 40).toLowerCase().replace(/^@+/, '');
  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const firebaseIdToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken : '';
  const requestedRole = String(req.body?.role || 'Staff');
  const role = ALLOWED_STAFF_ROLES.includes(requestedRole as (typeof ALLOWED_STAFF_ROLES)[number])
    ? requestedRole
    : 'Staff';

  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: 'Staff full name is required.' });
  }
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    return res.status(400).json({
      error: 'Staff username must be 3–30 characters (letters, numbers, dots, hyphens, or underscores).',
    });
  }

  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || 'Valid real @gmail.com address is required.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: 'Unable to verify Gmail domain mail servers right now.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }

  let verifiedGoogleUid = '';
  let gmailConnected = 0;
  let email = gmailCheck.email;

  if (firebaseIdToken) {
    try {
      const verified = await verifyFirebaseGoogleIdToken(firebaseIdToken);
      if (verified.email !== gmailCheck.email) {
        return res.status(400).json({
          error: `Gmail mismatch: entered ${gmailCheck.email}, but verified Google account is ${verified.email}.`,
          code: 'INVALID_GMAIL',
          invalidGmail: true,
        });
      }
      verifiedGoogleUid = verified.uid;
      gmailConnected = 1;
      email = verified.email;
    } catch (err: unknown) {
      if (err instanceof GmailVerificationError) {
        return res.status(400).json({ error: err.message, code: err.code, invalidGmail: true });
      }
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Google verification failed.',
        code: 'INVALID_GMAIL',
        invalidGmail: true,
      });
    }
  }

  if (password.length < 8) {
    return res.status(400).json({ error: 'Staff password must be at least 8 characters.' });
  }

  const emailConflict = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(email);
  if (emailConflict) {
    return res.status(409).json({
      error: 'That Gmail address is already registered.',
      code: 'INVALID_GMAIL',
      invalidGmail: true,
    });
  }
  const usernameConflict = db
    .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
    .get(username);
  if (usernameConflict) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  const pwHash = hashPassword(password);
  const staffId = db.transaction(() => {
    db.prepare(
      'DELETE FROM deleted_staff_tombstones WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)'
    ).run(email, username);
    const info = db
      .prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(email, username, pwHash, fullName, gmailConnected, verifiedGoogleUid, gmailConnected);
    const uid = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, ?, ?)').run(
      uid,
      role,
      req.authUser!.id
    );
    return uid;
  })();

  checkpointDatabase();
  logAudit(req, 'CREATE_STAFF_ACCOUNT', 'users', String(staffId), {
    username,
    email,
    role,
    gmailConnected: Boolean(gmailConnected),
  });
  const createdMember = queryStaffMembersWithSnapshots().find((m) => m.id === staffId) || null;
  res.status(201).json({
    id: staffId,
    message: gmailConnected
      ? `Staff account @${username} created & connected to ${email}.`
      : `Staff account @${username} created. Staff must verify ${email} via Google Sign-In on first login.`,
    staffMember: createdMember,
  });
});

adminRouter.post('/staff-members/restore', requirePermission('staff.manage'), (req: AuthedRequest, res) => {
  const rawSnapshots: unknown[] = Array.isArray(req.body?.snapshots) ? req.body.snapshots : [];
  let restoredCount = 0;
  for (const item of rawSnapshots.slice(0, 100)) {
    if (typeof item !== 'string' || !item) continue;
    const result = restoreStaffFromSnapshot(item, { respectTombstone: true });
    if (result?.restored) {
      restoredCount += 1;
    }
  }
  if (restoredCount > 0) {
    checkpointDatabase();
  }
  res.json({
    restoredCount,
    staffMembers: queryStaffMembersWithSnapshots(),
  });
});

adminRouter.put('/staff-members/:id', requirePermission('staff.manage'), (req: AuthedRequest, res) => {
  const sid = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT u.id, u.email, u.username, ur.role
       FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
    )
    .get(sid) as { id: number; email: string; username: string; role: string } | undefined;

  if (!existing) {
    return res.status(404).json({ error: 'Staff account not found (Admin account cannot be altered here).' });
  }

  const nextRole = req.body?.role ? String(req.body.role) : existing.role;
  if (!ALLOWED_STAFF_ROLES.includes(nextRole as (typeof ALLOWED_STAFF_ROLES)[number])) {
    return res.status(400).json({ error: 'Invalid staff role.' });
  }

  const nextStatus =
    req.body?.status === 'suspended' ? 'suspended' : req.body?.status === 'active' ? 'active' : undefined;
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (newPassword && newPassword.length < 8) {
    return res.status(400).json({ error: 'New staff password must be at least 8 characters.' });
  }

  db.transaction(() => {
    if (nextStatus) {
      db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(nextStatus, sid);
    }
    if (newPassword) {
      db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
        hashPassword(newPassword),
        sid
      );
    }
    if (nextRole !== existing.role) {
      db.prepare('UPDATE user_roles SET role = ?, assigned_by = ? WHERE user_id = ?').run(
        nextRole,
        req.authUser!.id,
        sid
      );
    }
  })();

  checkpointDatabase();
  logAudit(req, 'UPDATE_STAFF_ACCOUNT', 'users', String(sid), {
    username: existing.username,
    role: nextRole,
    status: nextStatus,
    passwordReset: Boolean(newPassword),
  });
  const updatedMember = queryStaffMembersWithSnapshots().find((m) => m.id === sid) || null;
  res.json({ message: 'Staff account updated.', staffMember: updatedMember });
});

adminRouter.delete('/staff-members/:id', requirePermission('staff.manage'), (req: AuthedRequest, res) => {
  const sid = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT u.id, u.email, u.username, ur.role
       FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
    )
    .get(sid) as { id: number; email: string; username: string; role: string } | undefined;

  if (!existing) {
    return res.status(404).json({ error: 'Staff account not found.' });
  }

  db.transaction(() => {
    db.prepare(
      `INSERT INTO deleted_staff_tombstones (username, email, deleted_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET username = excluded.username, deleted_at = excluded.deleted_at`
    ).run(existing.username || '', existing.email);
    db.prepare('DELETE FROM users WHERE id = ?').run(sid);
  })();

  checkpointDatabase();
  logAudit(req, 'DELETE_STAFF_ACCOUNT', 'users', String(sid), {
    username: existing.username,
    email: existing.email,
    role: existing.role,
  });
  res.json({
    message: 'Staff account removed.',
    deletedAccount: { id: existing.id, username: existing.username, email: existing.email },
  });
});

adminRouter.post('/staff-members/delete', requirePermission('staff.manage'), (req: AuthedRequest, res) => {
  const deleteAll = Boolean(req.body?.deleteAll);
  const rawIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = Array.from(
    new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
  );

  if (!deleteAll && ids.length === 0) {
    return res.status(400).json({ error: 'Select at least one staff account to delete.' });
  }

  const targetRows = deleteAll
    ? (db
        .prepare(
          `SELECT u.id, u.email, u.username, ur.role
           FROM users u JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
        )
        .all() as { id: number; email: string; username: string; role: string }[])
    : (db
        .prepare(
          `SELECT u.id, u.email, u.username, ur.role
           FROM users u JOIN user_roles ur ON ur.user_id = u.id
           WHERE u.id IN (${ids.map(() => '?').join(',')})
             AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
        )
        .all(...ids) as { id: number; email: string; username: string; role: string }[]);

  if (targetRows.length === 0) {
    return res.status(404).json({ error: 'No matching staff accounts found.' });
  }

  db.transaction(() => {
    const tombstoneStmt = db.prepare(
      `INSERT INTO deleted_staff_tombstones (username, email, deleted_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET username = excluded.username, deleted_at = excluded.deleted_at`
    );
    const delStmt = db.prepare('DELETE FROM users WHERE id = ?');
    for (const row of targetRows) {
      tombstoneStmt.run(row.username || '', row.email);
      delStmt.run(row.id);
    }
  })();

  checkpointDatabase();
  logAudit(req, 'BULK_DELETE_STAFF_ACCOUNTS', 'users', targetRows.map((r) => r.id).join(','), {
    count: targetRows.length,
    usernames: targetRows.map((r) => r.username),
  });

  res.json({
    deletedCount: targetRows.length,
    deletedAccounts: targetRows.map((r) => ({ id: r.id, username: r.username, email: r.email })),
    message:
      targetRows.length === 1
        ? 'Staff account removed.'
        : `Removed ${targetRows.length} staff accounts.`,
  });
});

adminRouter.delete('/account', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const confirmText = sanitizeText(req.body?.confirmText, 20).toUpperCase();

  if (confirmText !== 'DELETE') {
    return res.status(400).json({ error: 'Type DELETE to confirm removing your Admin account.' });
  }
  if (!password) {
    return res.status(400).json({ error: 'Current Admin password is required.' });
  }

  const adminRow = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.password_hash, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Super Admin', 'Admin')
       LIMIT 1`
    )
    .get(req.authUser!.id) as
    | { id: number; email: string; username: string | null; password_hash: string; role: string }
    | undefined;

  if (!adminRow) {
    return res.status(404).json({ error: 'Admin account record not found.' });
  }

  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  const passwordValid =
    verifyPassword(password, adminRow.password_hash) ||
    Boolean(envPasscode && password === envPasscode);

  if (!passwordValid) {
    return res.status(401).json({ error: 'Incorrect Admin password.' });
  }

  db.transaction(() => {
    logAudit(req, 'DELETE_ADMIN_SELF_ACCOUNT', 'users', String(adminRow.id), {
      email: adminRow.email,
      username: adminRow.username,
      role: adminRow.role,
    });
    db.prepare('DELETE FROM users WHERE id = ?').run(adminRow.id);
  })();
  checkpointDatabase();

  res.json({
    ok: true,
    message: 'Admin account deleted. You can create a new Super Admin account on /admin/login.',
  });
});

adminRouter.post('/staff', requirePermission('staff.manage'), (_req: AuthedRequest, res) => {
  return res.status(403).json({
    error: 'Single-admin policy is active: only 1 Admin account is permitted. Use /staff-members to create Staff accounts.',
  });
});

adminRouter.put('/staff/:id/role', requirePermission('staff.manage'), (_req: AuthedRequest, res) => {
  return res.status(403).json({
    error: 'Single-admin policy is active: only 1 Admin account is permitted.',
  });
});

// J. Settings, Inquiries & Audit Logs
adminRouter.get('/settings', requirePermission('settings.manage'), (_req, res) => {
  const rows = db
    .prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key != 'vapid_private_key'")
    .all() as {
    setting_key: string;
    setting_value: string;
  }[];
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.setting_key] = r.setting_value;
  // Never expose secret API keys to dashboard
  settings.paymongo_secret_configured = isPayMongoConfigured() ? '1' : '0';
  const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 100').all();
  const inquiries = db.prepare('SELECT * FROM support_inquiries ORDER BY created_at DESC LIMIT 60').all();
  const staffMembers = queryStaffMembersWithSnapshots();
  const pushStats = getPushStats();
  res.json({ settings, auditLogs, inquiries, staffMembers, pushStats });
});

adminRouter.put('/settings', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  const allowedKeys = [
    'store_name',
    'store_tagline',
    'store_email',
    'store_phone',
    'store_address',
    'facebook_url',
    'messenger_url',
    'shipping_mode',
    'shipping_base_fee_centavos',
    'shipping_flat_fee_centavos',
    'free_shipping_threshold_centavos',
    'tax_rate_percent',
    'paymongo_mode',
    'notify_email_enabled',
    'gcash_enabled',
    'gcash_mode',
    'gcash_account_name',
    'gcash_account_number',
    'gcash_qr_url',
    'gcash_instructions',
    'bpi_enabled',
    'bpi_account_name',
    'bpi_account_number',
    'bpi_qr_url',
    'bpi_instructions',
    'cod_enabled',
    'cash_payment_enabled',
  ];

  const payload = { ...(req.body || {}) } as Record<string, unknown>;
  if (payload.shipping_mode !== undefined) {
    payload.shipping_mode =
      payload.shipping_mode === 'flat'
        ? 'flat'
        : payload.shipping_mode === 'distance'
        ? 'distance'
        : 'free';
  }
  if (payload.paymongo_mode !== undefined) {
    payload.paymongo_mode = payload.paymongo_mode === 'live' ? 'live' : 'test';
  }
  if (payload.gcash_mode !== undefined) {
    payload.gcash_mode = payload.gcash_mode === 'paymongo' ? 'paymongo' : 'direct_qr';
  }
  for (const boolKey of ['gcash_enabled', 'bpi_enabled', 'cod_enabled', 'cash_payment_enabled']) {
    if (payload[boolKey] !== undefined) {
      payload[boolKey] =
        payload[boolKey] === '0' || payload[boolKey] === false || payload[boolKey] === 0 ? '0' : '1';
    }
  }
  if (payload.store_address !== undefined) {
    const rawAddr = sanitizeText(String(payload.store_address), 1000);
    if (
      /^(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps|share\.google|g\.page|waze\.com)/i.test(
        rawAddr
      )
    ) {
      const normalizedMap = normalizeHttpUrlInput(rawAddr, 1000);
      payload.store_address = normalizedMap.valid ? normalizedMap.value : rawAddr;
    } else {
      payload.store_address = rawAddr;
    }
  }
  for (const urlField of ['facebook_url', 'messenger_url']) {
    if (payload[urlField] !== undefined) {
      const normalized = normalizeHttpUrlInput(payload[urlField], 600);
      if (!normalized.valid) {
        const label = urlField === 'facebook_url' ? 'Facebook Page URL' : 'Messenger Link';
        return res.status(400).json({
          error: `Please enter a valid ${label} (for example: https://facebook.com/yourpage).`,
        });
      }
      payload[urlField] = normalized.value;
    }
  }
  for (const qrField of ['gcash_qr_url', 'bpi_qr_url']) {
    if (payload[qrField] !== undefined && String(payload[qrField]).trim() !== '') {
      const checked = resolveSafeImageUrl(payload[qrField], '__INVALID__');
      if (checked === '__INVALID__') {
        return res.status(400).json({ error: `Invalid QR code image path or URL for ${qrField}.` });
      }
      payload[qrField] = checked;
    }
  }
  for (const numField of ['shipping_base_fee_centavos', 'shipping_flat_fee_centavos', 'free_shipping_threshold_centavos']) {
    if (payload[numField] !== undefined) {
      const num = Number(payload[numField]);
      if (!Number.isFinite(num) || num < 0) {
        return res.status(400).json({ error: `Invalid non-negative value for ${numField}.` });
      }
      payload[numField] = String(Math.round(num));
    }
  }

  const stmt = db.prepare(
    `INSERT INTO store_settings (setting_key, setting_value, updated_by, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(setting_key) DO UPDATE SET
       setting_value = excluded.setting_value,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`
  );

  db.transaction(() => {
    for (const k of allowedKeys) {
      if (payload[k] !== undefined && payload[k] !== null) {
        const maxLen =
          k === 'gcash_qr_url' || k === 'bpi_qr_url'
            ? 1_500_000
            : k === 'store_address'
            ? 1000
            : k === 'facebook_url' || k === 'messenger_url' || k === 'gcash_instructions' || k === 'bpi_instructions'
            ? 600
            : 500;
        stmt.run(k, sanitizeText(String(payload[k]), maxLen), req.authUser!.id);
      }
    }
  })();

  const updatedRows = db
    .prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key != 'vapid_private_key'")
    .all() as { setting_key: string; setting_value: string }[];
  const updatedSettings: Record<string, string> = {};
  for (const r of updatedRows) updatedSettings[r.setting_key] = r.setting_value;
  updatedSettings.paymongo_secret_configured = isPayMongoConfigured() ? '1' : '0';

  logAudit(req, 'UPDATE_STORE_SETTINGS', 'store_settings', 'global');
  checkpointDatabase();
  emitLiveSync(['settings', 'payments'], { source: 'admin' });
  res.json({ message: 'Store settings saved.', settings: updatedSettings });
});

adminRouter.put('/inquiries/:id', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const status = ['Open', 'In Progress', 'Resolved'].includes(req.body?.status) ? req.body.status : 'Resolved';
  db.prepare('UPDATE support_inquiries SET status = ? WHERE id = ?').run(status, id);
  logAudit(req, 'UPDATE_INQUIRY_STATUS', 'support_inquiries', String(id), { status });
  emitLiveSync(['inquiries'], { source: 'admin' });
  res.json({ ok: true });
});

adminRouter.delete('/audit-logs/:id', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid audit log ID.' });
  }
  const info = db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id);
  checkpointDatabase();
  res.json({ ok: true, deleted: info.changes });
});

adminRouter.post('/audit-logs/bulk-delete', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  if (req.body?.all === true) {
    const info = db.prepare('DELETE FROM audit_logs').run();
    checkpointDatabase();
    return res.json({ ok: true, deleted: info.changes });
  }
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const validIds: number[] = [];
  for (const val of rawIds) {
    const n = Number(val);
    if (Number.isInteger(n) && n > 0 && !validIds.includes(n)) {
      validIds.push(n);
    }
    if (validIds.length >= 500) break;
  }
  if (validIds.length === 0) {
    return res.status(400).json({ error: 'No valid audit log IDs selected.' });
  }
  const placeholders = validIds.map(() => '?').join(', ');
  const info = db.prepare(`DELETE FROM audit_logs WHERE id IN (${placeholders})`).run(...validIds);
  checkpointDatabase();
  res.json({ ok: true, deleted: info.changes });
});

adminRouter.post('/push/broadcast', requirePermission('settings.manage'), async (req: AuthedRequest, res) => {
  const title = sanitizeText(req.body?.title, 100);
  const message = sanitizeText(req.body?.message, 260);
  const urlInput = sanitizeText(req.body?.url, 200);
  const rawTarget = req.body?.target;

  if (!title || !message) {
    return res.status(400).json({ error: 'Notification title and message are required.' });
  }

  const targetUrl = urlInput && urlInput.startsWith('/') ? urlInput : '/';
  let audiences: PushAudience[] = ['customer'];
  if (rawTarget === 'staff') {
    audiences = ['staff'];
  } else if (rawTarget === 'all') {
    audiences = ['customer', 'staff', 'admin'];
  }

  const outcome = await sendPushNotification({
    audience: audiences,
    title,
    body: message,
    url: targetUrl,
    tag: 'dtb-broadcast',
  });

  logAudit(req, 'BROADCAST_PUSH_NOTIFICATION', 'push_subscriptions', audiences.join(','), {
    title,
    sent: outcome.sent,
    failed: outcome.failed,
  });

  res.json({
    ok: true,
    ...outcome,
    pushStats: getPushStats(),
    message:
      outcome.sent > 0
        ? `Push notification delivered to ${outcome.sent} subscribed device(s).`
        : 'No matching active push subscribers yet.',
  });
});

adminRouter.post('/factory-reset', requirePermission('settings.manage'), (req: AuthedRequest, res) => {
  const confirmText = sanitizeText(req.body?.confirmText, 20).toUpperCase();
  if (confirmText !== 'RESET') {
    return res.status(400).json({ error: 'Type RESET to confirm clearing system data.' });
  }

  const includeStaff = req.body?.includeStaff !== false;
  const includeAdmin = req.body?.includeAdmin === true;
  const resetSettings = req.body?.resetSettings !== false;
  const nextAuthEpoch = `epoch_reset_${Date.now()}`;

  const clearedTables = [
    'cart_items',
    'carts',
    'wishlist_items',
    'wishlists',
    'pc_build_items',
    'pc_builds',
    'product_reviews',
    'product_images',
    'product_categories',
    'product_variants',
    'inventory_logs',
    'inventory',
    'order_items',
    'payment_webhook_events',
    'refunds',
    'payments',
    'shipping',
    'orders',
    'products',
    'promotions',
    'coupons',
    'support_inquiries',
    'notifications',
    'audit_logs',
    'uploaded_assets',
    'push_subscriptions',
    'deleted_staff_tombstones',
  ];

  const tx = db.transaction(() => {
    for (const table of clearedTables) {
      db.prepare(`DELETE FROM ${table}`).run();
    }

    if (includeAdmin) {
      db.prepare('DELETE FROM addresses').run();
      db.prepare('DELETE FROM customer_profiles').run();
      db.prepare('DELETE FROM user_roles').run();
      db.prepare('DELETE FROM users').run();
      db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES ('auth_reset_epoch', ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(nextAuthEpoch);
    } else if (includeStaff) {
      // Keep Admin/Super Admin accounts only; clear customers and staff
      db.prepare(
        `DELETE FROM users WHERE id NOT IN (
           SELECT user_id FROM user_roles WHERE role IN ('Super Admin', 'Admin')
         )`
      ).run();
    } else {
      // Keep Admin and Staff accounts; clear customer accounts
      db.prepare(
        `DELETE FROM users WHERE id NOT IN (
           SELECT user_id FROM user_roles WHERE role IN ('Super Admin', 'Admin', 'Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
         )`
      ).run();
    }

    if (resetSettings) {
      const blankKeys: [string, string][] = [
        ['store_email', ''],
        ['store_phone', ''],
        ['store_address', ''],
        ['facebook_url', ''],
        ['messenger_url', ''],
        ['shipping_mode', 'free'],
        ['shipping_base_fee_centavos', '0'],
        ['shipping_flat_fee_centavos', '0'],
        ['free_shipping_threshold_centavos', '0'],
        ['paymongo_mode', process.env.PAYMONGO_MODE || 'test'],
        ['gcash_enabled', '1'],
        ['gcash_mode', 'direct_qr'],
        ['gcash_account_name', ''],
        ['gcash_account_number', ''],
        ['gcash_qr_url', ''],
        ['gcash_instructions', 'Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below.'],
        ['bpi_enabled', '1'],
        ['bpi_account_name', ''],
        ['bpi_account_number', ''],
        ['bpi_qr_url', ''],
        ['bpi_instructions', 'Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below.'],
        ['cod_enabled', '1'],
        ['cash_payment_enabled', '1'],
      ];
      const upsertSetting = db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      );
      for (const [k, v] of blankKeys) {
        upsertSetting.run(k, v);
      }
    }

    // Reset auto-increment counters for wiped tables if sqlite_sequence exists
    const seqExists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
      .get();
    if (seqExists) {
      const seqTables = includeAdmin
        ? [...clearedTables, 'addresses', 'customer_profiles', 'users']
        : clearedTables;
      const delSeq = db.prepare('DELETE FROM sqlite_sequence WHERE name = ?');
      for (const tbl of seqTables) {
        delSeq.run(tbl);
      }
    }
  });

  tx();

  if (!IS_VERCEL) {
    try {
      const uploadDir = path.join(getUploadsRootDir(), 'products');
      if (fs.existsSync(uploadDir)) {
        for (const entry of fs.readdirSync(uploadDir)) {
          try {
            fs.rmSync(path.join(uploadDir, entry), { recursive: true, force: true });
          } catch {
            // Ignore individual file removal error
          }
        }
      }
    } catch {
      // Ignore upload directory cleanup error
    }
  }

  checkpointDatabase();
  emitLiveSync(['products', 'inventory', 'orders', 'payments', 'settings', 'inquiries'], {
    source: 'admin',
  });

  res.json({
    ok: true,
    includeStaff,
    includeAdmin,
    resetSettings,
    authEpoch: includeAdmin ? nextAuthEpoch : undefined,
    message: includeAdmin
      ? 'System reset complete. All data and admin accounts cleared for brand-new setup.'
      : 'System data cleared. Categories, brands, and controls are ready for fresh setup.',
  });
});

