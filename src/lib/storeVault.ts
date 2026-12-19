export interface AdminCatalogVaultEntry {
  productKey: string;
  id?: number;
  sku: string;
  name: string;
  slug: string;
  brandId: number;
  brandName: string;
  categoryId: number;
  categoryIds: number[];
  categoryName: string;
  model: string;
  description: string;
  warrantyInfo: string;
  priceCentavos: number;
  salePriceCentavos: number | null;
  stockQty: number;
  status: 'Active' | 'Inactive' | 'Out of Stock';
  isFeatured: boolean;
  primaryImageUrl: string;
  updatedAt: number;
}

export interface AdminSettingsVaultEntry {
  settings: Record<string, string>;
  updatedAt: number;
}

const SETTINGS_VAULT_KEY = 'dtb_admin_settings_vault';
const SETTINGS_PENDING_CLOUD_SYNC_KEY = 'dtb_settings_pending_cloud_sync';
const CATALOG_VAULT_KEY = 'dtb_admin_catalog_vault';
const CATALOG_DELETED_KEY = 'dtb_admin_catalog_deleted';
const CATALOG_PENDING_CLOUD_DELETES_KEY = 'dtb_admin_catalog_pending_cloud_deletes';
const CATALOG_DIRTY_SKUS_KEY = 'dtb_admin_catalog_dirty_skus';

export function normalizeWebUrlClient(raw: string): { value: string; valid: boolean } {
  const clean = String(raw || '').trim();
  if (!clean) return { value: '', valid: true };
  if (clean.startsWith('/')) return { value: clean, valid: false };
  const candidate = /^https?:\/\//i.test(clean)
    ? clean
    : /^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(clean)
    ? `https://${clean}`
    : clean;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { value: clean, valid: false };
    }
    return { value: parsed.toString(), valid: true };
  } catch {
    return { value: clean, valid: false };
  }
}

export function deriveProductDocId(idOrSku: string | number): string {
  const clean = String(idOrSku || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  return clean || 'item';
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function markSettingsPendingCloudSync(pending: boolean): void {
  try {
    if (pending) {
      localStorage.setItem(SETTINGS_PENDING_CLOUD_SYNC_KEY, String(Date.now()));
    } else {
      localStorage.removeItem(SETTINGS_PENDING_CLOUD_SYNC_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function isSettingsPendingCloudSync(): boolean {
  try {
    return Boolean(localStorage.getItem(SETTINGS_PENDING_CLOUD_SYNC_KEY));
  } catch {
    return false;
  }
}

export function getAdminProductDirtyMap(): Record<string, number> {
  return readJson<Record<string, number>>(CATALOG_DIRTY_SKUS_KEY, {});
}

export function markAdminProductDirty(sku?: string, updatedAt = Date.now()): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const map = getAdminProductDirtyMap();
  map[skuUpper] = updatedAt;
  writeJson(CATALOG_DIRTY_SKUS_KEY, map);
}

export function clearAdminProductDirty(sku?: string): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const map = getAdminProductDirtyMap();
  if (skuUpper in map) {
    delete map[skuUpper];
    writeJson(CATALOG_DIRTY_SKUS_KEY, map);
  }
}

export function clearAdminProductDirtyBatch(skus: string[]): void {
  if (skus.length === 0) return;
  const map = getAdminProductDirtyMap();
  let changed = false;
  for (const raw of skus) {
    const skuUpper = String(raw || '').trim().toUpperCase();
    if (skuUpper && skuUpper in map) {
      delete map[skuUpper];
      changed = true;
    }
  }
  if (changed) writeJson(CATALOG_DIRTY_SKUS_KEY, map);
}

export function saveAdminSettingsVault(settings: Record<string, string>): void {
  const entry: AdminSettingsVaultEntry = {
    settings: { ...settings },
    updatedAt: Date.now(),
  };
  writeJson(SETTINGS_VAULT_KEY, entry);
}

export function getAdminSettingsVault(): AdminSettingsVaultEntry | null {
  const parsed = readJson<AdminSettingsVaultEntry | null>(SETTINGS_VAULT_KEY, null);
  if (!parsed || typeof parsed !== 'object' || !parsed.settings) return null;
  return parsed;
}

export function getCatalogDeletedMap(): Record<string, number> {
  return readJson<Record<string, number>>(CATALOG_DELETED_KEY, {});
}

export function clearCatalogDeletedTombstone(productId?: number | string, sku?: string): void {
  const delMap = getCatalogDeletedMap();
  const pendingMap = readJson<Record<string, number>>(CATALOG_PENDING_CLOUD_DELETES_KEY, {});
  let changed = false;
  let pendingChanged = false;
  for (const raw of [productId !== undefined ? deriveProductDocId(productId) : '', sku ? `sku_${deriveProductDocId(sku.toUpperCase())}` : '']) {
    if (raw && raw in delMap) {
      delete delMap[raw];
      changed = true;
    }
    if (raw && raw in pendingMap) {
      delete pendingMap[raw];
      pendingChanged = true;
    }
  }
  if (changed) writeJson(CATALOG_DELETED_KEY, delMap);
  if (pendingChanged) writeJson(CATALOG_PENDING_CLOUD_DELETES_KEY, pendingMap);
}

export function markCatalogDeletedInVault(productId: number | string, sku?: string): string[] {
  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  const delMap = getCatalogDeletedMap();
  const pending = readJson<Record<string, number>>(CATALOG_PENDING_CLOUD_DELETES_KEY, {});
  const keysToDelete: string[] = [];

  const docId = deriveProductDocId(productId);
  if (docId) keysToDelete.push(docId);

  const upperSku = String(sku || '').trim().toUpperCase();
  for (const [k, v] of Object.entries(vault)) {
    if (
      String(v.id ?? '') === String(productId) ||
      v.productKey === docId ||
      (upperSku && v.sku.toUpperCase() === upperSku)
    ) {
      delete vault[k];
      if (!keysToDelete.includes(k)) keysToDelete.push(k);
    }
  }

  for (const key of keysToDelete) {
    delMap[key] = Date.now();
    pending[key] = Date.now();
  }
  if (upperSku) {
    delMap[`sku_${deriveProductDocId(upperSku)}`] = Date.now();
    clearAdminProductDirty(upperSku);
    clearAdminStockOverride(upperSku);
    clearAdminFeaturedOverride(upperSku);
  }

  writeJson(CATALOG_VAULT_KEY, vault);
  writeJson(CATALOG_DELETED_KEY, delMap);
  writeJson(CATALOG_PENDING_CLOUD_DELETES_KEY, pending);
  return keysToDelete;
}

export function getPendingCatalogCloudDeletes(): string[] {
  const map = readJson<Record<string, number>>(CATALOG_PENDING_CLOUD_DELETES_KEY, {});
  return Object.keys(map);
}

export function clearPendingCatalogCloudDeletes(keys: string[]): void {
  if (keys.length === 0) return;
  const map = readJson<Record<string, number>>(CATALOG_PENDING_CLOUD_DELETES_KEY, {});
  let changed = false;
  for (const k of keys) {
    if (k in map) {
      delete map[k];
      changed = true;
    }
  }
  if (changed) writeJson(CATALOG_PENDING_CLOUD_DELETES_KEY, map);
}

export function getAdminCatalogVault(): AdminCatalogVaultEntry[] {
  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  const delMap = getCatalogDeletedMap();
  return Object.values(vault).filter(
    (entry) =>
      entry &&
      !(entry.productKey in delMap) &&
      !(`sku_${deriveProductDocId(entry.sku.toUpperCase())}` in delMap)
  );
}

export function upsertAdminCatalogVault(
  rows: Array<{
    id?: unknown;
    productId?: unknown;
    sku?: unknown;
    name?: unknown;
    slug?: unknown;
    brand_id?: unknown;
    brandId?: unknown;
    brand_name?: unknown;
    brandName?: unknown;
    category_id?: unknown;
    categoryId?: unknown;
    category_ids?: unknown;
    categoryIds?: unknown;
    category_name?: unknown;
    categoryName?: unknown;
    model?: unknown;
    description?: unknown;
    warranty_info?: unknown;
    warrantyInfo?: unknown;
    price_centavos?: unknown;
    priceCentavos?: unknown;
    sale_price_centavos?: unknown;
    salePriceCentavos?: unknown;
    stock_qty?: unknown;
    stockQty?: unknown;
    status?: unknown;
    is_featured?: unknown;
    isFeatured?: unknown;
    primary_image?: unknown;
    primaryImageUrl?: unknown;
    images?: Array<{ image_url?: string }>;
  }>
): AdminCatalogVaultEntry[] {
  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  const delMap = getCatalogDeletedMap();
  const saved: AdminCatalogVaultEntry[] = [];

  for (const r of rows) {
    const sku = String(r.sku || '').trim().toUpperCase();
    const name = String(r.name || '').trim();
    if (!sku || !name) continue;
    const rawId = r.id ?? r.productId ?? sku;
    const productKey = deriveProductDocId(String(rawId));
    const skuTomb = `sku_${deriveProductDocId(sku)}`;
    if (productKey in delMap || skuTomb in delMap) continue;

    const rawImage =
      String(r.primary_image || r.primaryImageUrl || r.images?.[0]?.image_url || '').trim();
    const existing = vault[productKey];
    const resolvedImage =
      rawImage || (existing?.primaryImageUrl && !existing.primaryImageUrl.startsWith('/uploads/') ? existing.primaryImageUrl : '');

    const catIdsRaw = Array.isArray(r.category_ids)
      ? r.category_ids
      : Array.isArray(r.categoryIds)
      ? r.categoryIds
      : [Number(r.category_id ?? r.categoryId ?? 1)];
    const categoryIds = catIdsRaw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const categoryId = Number(r.category_id ?? r.categoryId ?? categoryIds[0] ?? 1);

    const statusRaw = String(r.status || 'Active');
    const status: AdminCatalogVaultEntry['status'] =
      statusRaw === 'Inactive' || statusRaw === 'Out of Stock' ? statusRaw : 'Active';

    const saleRaw = r.sale_price_centavos ?? r.salePriceCentavos;
    const salePriceCentavos =
      saleRaw !== null && saleRaw !== undefined && Number(saleRaw) > 0 ? Number(saleRaw) : null;

    const entry: AdminCatalogVaultEntry = {
      productKey,
      id: Number(r.id ?? r.productId) > 0 ? Number(r.id ?? r.productId) : existing?.id,
      sku,
      name,
      slug: String(r.slug || existing?.slug || `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${sku.toLowerCase()}`),
      brandId: Math.max(1, Number(r.brand_id ?? r.brandId ?? existing?.brandId ?? 1)),
      brandName: String(r.brand_name ?? r.brandName ?? existing?.brandName ?? 'Davao Tech Bargain'),
      categoryId: Math.max(1, categoryId),
      categoryIds: categoryIds.length > 0 ? categoryIds : [Math.max(1, categoryId)],
      categoryName: String(r.category_name ?? r.categoryName ?? existing?.categoryName ?? 'Laptops'),
      model: String(r.model ?? existing?.model ?? ''),
      description: String(r.description ?? existing?.description ?? ''),
      warrantyInfo: String(r.warranty_info ?? r.warrantyInfo ?? existing?.warrantyInfo ?? '1 Year Local Warranty'),
      priceCentavos: Math.max(0, Math.round(Number(r.price_centavos ?? r.priceCentavos ?? 0))),
      salePriceCentavos,
      stockQty: Math.max(0, Math.round(Number(r.stock_qty ?? r.stockQty ?? 0))),
      status,
      isFeatured: Boolean(Number(r.is_featured ?? (r.isFeatured ? 1 : 0))),
      primaryImageUrl: resolvedImage,
      updatedAt: Date.now(),
    };
    vault[productKey] = entry;
    saved.push(entry);
  }

  writeJson(CATALOG_VAULT_KEY, vault);
  return saved;
}

export interface LocalStockOverrideEntry {
  sku: string;
  productId?: number | string;
  baselineStock: number;
  deductedQty: number;
  updatedAt: number;
}

interface LocalOrderStockReceipt {
  orderNumber: string;
  items: Array<{ sku: string; quantity: number }>;
  createdAt: number;
}

const LOCAL_STOCK_OVERRIDES_KEY = 'dtb_local_stock_overrides';
const LOCAL_ORDER_STOCK_RECEIPTS_KEY = 'dtb_local_order_stock_receipts';

export function getLocalStockOverrides(): Record<string, LocalStockOverrideEntry> {
  return readJson<Record<string, LocalStockOverrideEntry>>(LOCAL_STOCK_OVERRIDES_KEY, {});
}

export function clearLocalStockOverride(sku?: string): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const map = getLocalStockOverrides();
  if (skuUpper in map) {
    delete map[skuUpper];
    writeJson(LOCAL_STOCK_OVERRIDES_KEY, map);
  }
}

export function recordLocalCheckoutStockDeductions(
  orderNumber: string,
  items: Array<{
    productId: number | string;
    sku: string;
    quantity: number;
    currentStock: number;
  }>
): void {
  if (!items.length) return;
  const map = getLocalStockOverrides();
  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  const receipts = readJson<Record<string, LocalOrderStockReceipt>>(LOCAL_ORDER_STOCK_RECEIPTS_KEY, {});
  const now = Date.now();
  const receiptItems: Array<{ sku: string; quantity: number }> = [];
  let vaultChanged = false;

  for (const item of items) {
    const skuUpper = String(item.sku || '').trim().toUpperCase();
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    if (!skuUpper) continue;

    const existing = map[skuUpper];
    if (existing) {
      map[skuUpper] = {
        ...existing,
        deductedQty: existing.deductedQty + qty,
        updatedAt: now,
      };
    } else {
      const base = Math.max(0, Math.round(Number(item.currentStock) || 0));
      map[skuUpper] = {
        sku: skuUpper,
        productId: item.productId,
        baselineStock: base,
        deductedQty: qty,
        updatedAt: now,
      };
    }
    receiptItems.push({ sku: skuUpper, quantity: qty });

    for (const [k, v] of Object.entries(vault)) {
      if (v.sku.toUpperCase() === skuUpper) {
        const nextStock = Math.max(0, v.stockQty - qty);
        vault[k] = {
          ...v,
          stockQty: nextStock,
          status: nextStock <= 0 ? 'Out of Stock' : v.status === 'Inactive' ? 'Inactive' : 'Active',
          updatedAt: now,
        };
        vaultChanged = true;
      }
    }
  }

  writeJson(LOCAL_STOCK_OVERRIDES_KEY, map);
  if (vaultChanged) writeJson(CATALOG_VAULT_KEY, vault);
  if (orderNumber && receiptItems.length > 0) {
    receipts[orderNumber.toUpperCase()] = {
      orderNumber: orderNumber.toUpperCase(),
      items: receiptItems,
      createdAt: now,
    };
    writeJson(LOCAL_ORDER_STOCK_RECEIPTS_KEY, receipts);
  }
}

export function restoreLocalCheckoutStockDeductions(orderNumber: string): void {
  const key = String(orderNumber || '').trim().toUpperCase();
  if (!key) return;
  const receipts = readJson<Record<string, LocalOrderStockReceipt>>(LOCAL_ORDER_STOCK_RECEIPTS_KEY, {});
  const rec = receipts[key];
  if (!rec) return;

  const map = getLocalStockOverrides();
  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  const now = Date.now();
  let vaultChanged = false;

  for (const item of rec.items) {
    const skuUpper = item.sku.toUpperCase();
    const existing = map[skuUpper];
    if (existing) {
      const remaining = existing.deductedQty - item.quantity;
      if (remaining <= 0) {
        delete map[skuUpper];
      } else {
        map[skuUpper] = { ...existing, deductedQty: remaining, updatedAt: now };
      }
    }
    for (const [k, v] of Object.entries(vault)) {
      if (v.sku.toUpperCase() === skuUpper) {
        const restored = v.stockQty + item.quantity;
        vault[k] = {
          ...v,
          stockQty: restored,
          status: restored > 0 && v.status === 'Out of Stock' ? 'Active' : v.status,
          updatedAt: now,
        };
        vaultChanged = true;
      }
    }
  }

  delete receipts[key];
  writeJson(LOCAL_STOCK_OVERRIDES_KEY, map);
  writeJson(LOCAL_ORDER_STOCK_RECEIPTS_KEY, receipts);
  if (vaultChanged) writeJson(CATALOG_VAULT_KEY, vault);
}

export interface AdminStockOverrideEntry {
  sku: string;
  stockQty: number;
  status: 'Active' | 'Inactive' | 'Out of Stock';
  updatedAt: number;
}

const ADMIN_STOCK_OVERRIDES_KEY = 'dtb_admin_stock_overrides';

export function getAdminStockOverrides(): Record<string, AdminStockOverrideEntry> {
  return readJson<Record<string, AdminStockOverrideEntry>>(ADMIN_STOCK_OVERRIDES_KEY, {});
}

export function clearAdminStockOverride(sku?: string): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const map = getAdminStockOverrides();
  if (skuUpper in map) {
    delete map[skuUpper];
    writeJson(ADMIN_STOCK_OVERRIDES_KEY, map);
  }
}

export function setAdminStockOverride(
  sku: string,
  stockQty: number,
  statusHint?: string
): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const cleanQty = Math.max(0, Math.round(Number(stockQty) || 0));
  const resolvedStatus: 'Active' | 'Inactive' | 'Out of Stock' =
    statusHint === 'Inactive'
      ? 'Inactive'
      : cleanQty <= 0
      ? 'Out of Stock'
      : 'Active';

  const map = getAdminStockOverrides();
  map[skuUpper] = {
    sku: skuUpper,
    stockQty: cleanQty,
    status: resolvedStatus,
    updatedAt: Date.now(),
  };
  writeJson(ADMIN_STOCK_OVERRIDES_KEY, map);
  clearLocalStockOverride(skuUpper);

  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  let vaultChanged = false;
  for (const [k, v] of Object.entries(vault)) {
    if (v.sku.toUpperCase() === skuUpper) {
      vault[k] = {
        ...v,
        stockQty: cleanQty,
        status: resolvedStatus,
        updatedAt: Date.now(),
      };
      vaultChanged = true;
    }
  }
  if (vaultChanged) {
    writeJson(CATALOG_VAULT_KEY, vault);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
  }
}

export interface AdminFeaturedOverrideEntry {
  sku: string;
  isFeatured: boolean;
  updatedAt: number;
}

const ADMIN_FEATURED_OVERRIDES_KEY = 'dtb_admin_featured_overrides';

export function getAdminFeaturedOverrides(): Record<string, AdminFeaturedOverrideEntry> {
  return readJson<Record<string, AdminFeaturedOverrideEntry>>(ADMIN_FEATURED_OVERRIDES_KEY, {});
}

export function clearAdminFeaturedOverride(sku?: string): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const map = getAdminFeaturedOverrides();
  if (skuUpper in map) {
    delete map[skuUpper];
    writeJson(ADMIN_FEATURED_OVERRIDES_KEY, map);
  }
}

export function setAdminFeaturedOverride(sku: string, isFeatured: boolean): void {
  const skuUpper = String(sku || '').trim().toUpperCase();
  if (!skuUpper) return;
  const now = Date.now();
  const map = getAdminFeaturedOverrides();
  map[skuUpper] = {
    sku: skuUpper,
    isFeatured: Boolean(isFeatured),
    updatedAt: now,
  };
  writeJson(ADMIN_FEATURED_OVERRIDES_KEY, map);

  const vault = readJson<Record<string, AdminCatalogVaultEntry>>(CATALOG_VAULT_KEY, {});
  let vaultChanged = false;
  for (const [k, v] of Object.entries(vault)) {
    if (v.sku.toUpperCase() === skuUpper) {
      vault[k] = {
        ...v,
        isFeatured: Boolean(isFeatured),
        updatedAt: now,
      };
      vaultChanged = true;
    }
  }
  if (vaultChanged) {
    writeJson(CATALOG_VAULT_KEY, vault);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
  }
}

export function pickLatestCloudBySku<T extends { sku?: string; updatedAtMs?: number }>(
  items: T[]
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const skuKey = String(item.sku || '').trim().toUpperCase();
    if (!skuKey) continue;
    const prev = map.get(skuKey);
    if (!prev || (item.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
      map.set(skuKey, item);
    }
  }
  return map;
}

export function clearAllStoreVaults(): void {
  if (typeof window === 'undefined') return;
  const keys = [
    SETTINGS_VAULT_KEY,
    SETTINGS_PENDING_CLOUD_SYNC_KEY,
    CATALOG_VAULT_KEY,
    CATALOG_DELETED_KEY,
    CATALOG_PENDING_CLOUD_DELETES_KEY,
    CATALOG_DIRTY_SKUS_KEY,
    LOCAL_STOCK_OVERRIDES_KEY,
    LOCAL_ORDER_STOCK_RECEIPTS_KEY,
    ADMIN_STOCK_OVERRIDES_KEY,
    ADMIN_FEATURED_OVERRIDES_KEY,
  ];
  for (const key of keys) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage removal errors
    }
  }
  window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
}


