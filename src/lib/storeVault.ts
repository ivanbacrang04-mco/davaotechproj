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
const CATALOG_VAULT_KEY = 'dtb_admin_catalog_vault';
const CATALOG_DELETED_KEY = 'dtb_admin_catalog_deleted';
const CATALOG_PENDING_CLOUD_DELETES_KEY = 'dtb_admin_catalog_pending_cloud_deletes';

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
