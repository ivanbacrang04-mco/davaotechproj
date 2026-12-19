import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bike,
  Box,
  Check,
  ChevronDown,
  CloudOff,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Landmark,
  LayoutDashboard,
  LocateFixed,
  LogOut,
  MapPin,
  Menu,
  Navigation,
  PackageCheck,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShoppingBag,
  Square,
  Star,
  Store,
  Trash2,
  Truck,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { useApp, useLiveSync } from '../../context/AppContext.tsx';
import {
  useFirebase,
  type CloudCatalogProduct,
  type CloudInventoryLogRecord,
  type CloudOrderRecord,
  type CloudPaymentRecord,
} from '../../context/FirebaseContext.tsx';
import {
  apiFetch,
  downloadOrderInvoicePDF,
  formatPHP,
  getClientAuthEpoch,
  isQuotaExceededError,
} from '../../lib/api.ts';
import { GooglePopupBlockedError, isGoogleAuthInEmbeddedFrame } from '../../lib/firebase.ts';
import { prepareUploadImageDataUrl } from '../../lib/imageUpload.ts';
import {
  clearPendingCloudDeletes,
  getAdminStaffVault,
  getPendingCloudDeletes,
  getStaffDeletedMap,
  upsertAdminStaffVault,
} from '../../lib/staffVault.ts';
import { getAdminVault } from '../../lib/adminVault.ts';
import {
  clearAdminProductDirty,
  clearCatalogDeletedTombstone,
  clearLocalStockOverride,
  clearPendingCatalogCloudDeletes,
  deriveProductDocId,
  getAdminCatalogVault,
  getAdminFeaturedOverrides,
  getAdminProductDirtyMap,
  getAdminSettingsVault,
  getAdminStockOverrides,
  getCatalogDeletedMap,
  getPendingCatalogCloudDeletes,
  isSettingsPendingCloudSync,
  markAdminProductDirty,
  markCatalogDeletedInVault,
  markSettingsPendingCloudSync,
  pickLatestCloudBySku,
  saveAdminSettingsVault,
  setAdminFeaturedOverride,
  setAdminStockOverride,
  upsertAdminCatalogVault,
} from '../../lib/storeVault.ts';
import { broadcastLiveSync } from '../../lib/liveBroadcast.ts';
import { BrandLogoMark, ProductImage } from '../BrandMark.tsx';
import { PushNotificationControl } from '../PWAControls.tsx';
import {
  dispatchGmpQuotaExceeded,
  GrabStyleTrackingMap,
  StoreHubLocationMap,
} from '../maps/DeliveryTrackingMap.tsx';
import {
  detectAddressLandmark,
  resolveFallbackLocationPoint,
  STORE_ORIGIN,
} from '../../shared/shipping.ts';
import { validateRealGmailAddress } from '../../shared/gmail.ts';
import {
  AdminCustomersModule,
  AdminPaymentsModule,
  AdminReportsModule,
  AdminSettingsModule,
  AdminStaffModule,
} from './AdminModules.tsx';
import { AdminLoginPage } from './AdminLoginPage.tsx';
import type { OrderStatus } from '../../shared/types.ts';

type AdminTab =
  | 'overview'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'tracking'
  | 'payments'
  | 'customers'
  | 'reports'
  | 'staff'
  | 'settings';

const ADMIN_RIDER_STAGES = [
  'Preparing Dispatch',
  'Picked Up from Store',
  'Out for Delivery',
  'Arriving Soon',
  'Delivered',
] as const;

function parseAdminCloudItemsJson(itemsJson?: string): Record<string, unknown>[] {
  if (!itemsJson) return [];
  try {
    const parsed = JSON.parse(itemsJson);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

function getAdminOrderItemsPreview(o: Record<string, unknown>): string {
  const items = Array.isArray(o.items) ? (o.items as Record<string, unknown>[]) : [];
  if (items.length > 0) {
    return items
      .map((i) => `${Number(i.quantity || 1)}x ${String(i.product_name || 'Item')}`)
      .join(', ');
  }
  return String(o.items_summary || o.itemsSummary || 'Hardware Order');
}

function mergeAdminOrdersWithCloud(
  sqlOrders: Record<string, unknown>[],
  cloudOrders: CloudOrderRecord[]
): Record<string, unknown>[] {
  const byNumber = new Map<string, Record<string, unknown>>();
  for (const row of sqlOrders) {
    const num = String(row.order_number || '').trim().toUpperCase();
    if (!num) continue;
    const cLat =
      row.customer_lat !== null && row.customer_lat !== undefined && Number.isFinite(Number(row.customer_lat))
        ? Number(row.customer_lat)
        : null;
    const cLng =
      row.customer_lng !== null && row.customer_lng !== undefined && Number.isFinite(Number(row.customer_lng))
        ? Number(row.customer_lng)
        : null;
    const landmark =
      String(row.landmark_label || '').trim() ||
      detectAddressLandmark({
        shippingAddress: String(row.shipping_address || ''),
        city: String(row.city || ''),
        province: String(row.province || ''),
        postalCode: String(row.postal_code || ''),
        lat: cLat,
        lng: cLng,
      });
    byNumber.set(num, { ...row, landmark_label: landmark });
  }

  for (const c of cloudOrders) {
    const num = String(c.orderNumber || '').trim().toUpperCase();
    if (!num) continue;
    const existing = byNumber.get(num);
    const parsedItems = parseAdminCloudItemsJson(c.itemsJson);
    if (existing) {
      const sqlUpdated = String(existing.rider_updated_at || '');
      const cloudNewer = c.riderUpdatedAt && (!sqlUpdated || c.riderUpdatedAt > sqlUpdated);
      byNumber.set(num, {
        ...existing,
        landmark_label: c.landmarkLabel || existing.landmark_label || '',
        customer_lat: existing.customer_lat ?? (c.hasCustomerCoords ? c.customerLat : null),
        customer_lng: existing.customer_lng ?? (c.hasCustomerCoords ? c.customerLng : null),
        rider_lat: cloudNewer && c.hasRiderCoords ? c.riderLat : existing.rider_lat ?? (c.hasRiderCoords ? c.riderLat : null),
        rider_lng: cloudNewer && c.hasRiderCoords ? c.riderLng : existing.rider_lng ?? (c.hasRiderCoords ? c.riderLng : null),
        rider_name: cloudNewer && c.riderName ? c.riderName : existing.rider_name || c.riderName,
        rider_phone: cloudNewer && c.riderPhone ? c.riderPhone : existing.rider_phone || c.riderPhone,
        rider_status: cloudNewer && c.riderStatus ? c.riderStatus : existing.rider_status || c.riderStatus,
        rider_updated_at: cloudNewer ? c.riderUpdatedAt : existing.rider_updated_at || c.riderUpdatedAt,
        order_status: cloudNewer && c.orderStatus ? c.orderStatus : existing.order_status,
        carrier: existing.carrier || c.carrier,
        tracking_number: existing.tracking_number || c.trackingNumber,
        items:
          Array.isArray(existing.items) && existing.items.length > 0 ? existing.items : parsedItems,
      });
    } else {
      byNumber.set(num, {
        id: 0,
        is_cloud_only: true,
        order_number: num,
        customer_name: c.customerName,
        customer_email: c.customerEmail,
        customer_phone: c.customerPhone,
        shipping_address: c.shippingAddress,
        city: c.city,
        province: c.province,
        postal_code: c.postalCode,
        landmark_label:
          c.landmarkLabel ||
          detectAddressLandmark({
            shippingAddress: c.shippingAddress,
            city: c.city,
            province: c.province,
            postalCode: c.postalCode,
            lat: c.hasCustomerCoords ? c.customerLat : null,
            lng: c.hasCustomerCoords ? c.customerLng : null,
          }),
        order_notes: c.orderNotes,
        items_summary: c.itemsSummary,
        items: parsedItems,
        subtotal_centavos: c.subtotalCentavos,
        discount_centavos: c.discountCentavos,
        shipping_fee_centavos: c.shippingFeeCentavos,
        total_centavos: c.totalCentavos,
        order_status: c.orderStatus,
        payment_status: c.paymentStatus,
        payment_method: c.paymentMethod,
        shipping_method: c.shippingMethod,
        carrier: c.carrier,
        tracking_number: c.trackingNumber,
        estimated_delivery: c.estimatedDelivery,
        customer_lat: c.hasCustomerCoords ? c.customerLat : null,
        customer_lng: c.hasCustomerCoords ? c.customerLng : null,
        rider_lat: c.hasRiderCoords ? c.riderLat : null,
        rider_lng: c.hasRiderCoords ? c.riderLng : null,
        rider_heading: c.riderHeading,
        rider_name: c.riderName,
        rider_phone: c.riderPhone,
        rider_status: c.riderStatus,
        rider_updated_at: c.riderUpdatedAt,
        created_at: c.createdAtIso,
      });
    }
  }

  return Array.from(byNumber.values()).sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );
}

export function AdminDashboard() {
  const { user, authRestoring, logoutSession, navigate, notify, refreshSettings } = useApp();
  const {
    firebaseUser,
    firestoreConnected,
    loginWithGoogle,
    loginWithGoogleRedirect,
    isBootstrapAdmin,
    cloudStaffAccounts,
    syncStaffAccountsToCloud,
    deleteStaffAccountsFromCloud,
    fetchAdminAccountFromCloud,
    syncAdminAccountToCloud,
    cloudCatalog,
    cloudCatalogLoaded,
    syncProductsToCloudCatalog,
    deleteProductsFromCloudCatalog,
    cloudStoreContact,
    syncStoreContactToCloud,
  } = useFirebase();
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [focusedTrackingOrderNumber, setFocusedTrackingOrderNumber] = useState<string | null>(null);
  const [connectingCloudDb, setConnectingCloudDb] = useState(false);
  const [cloudPopupBlocked, setCloudPopupBlocked] = useState<{ inFrame: boolean; message: string } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<Record<string, unknown>[]>([]);
  const [selectedNotifIds, setSelectedNotifIds] = useState<number[]>([]);
  const [deletingNotifs, setDeletingNotifs] = useState(false);

  const handleQuickConnectCloudDb = async () => {
    if (connectingCloudDb) return;
    setConnectingCloudDb(true);
    setCloudPopupBlocked(null);
    try {
      const fbUser = await loginWithGoogle();
      const adminVault = getAdminVault();
      if (adminVault?.adminSnapshot) {
        await syncAdminAccountToCloud(
          {
            fullName: adminVault.fullName,
            username: adminVault.username,
            email: adminVault.email,
            adminSnapshot: adminVault.adminSnapshot,
          },
          fbUser
        ).catch(() => false);
      }
      notify(`Cloud Database connected (${fbUser.email || 'Google'}).`, 'success');
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setCloudPopupBlocked({ inFrame: err.inFrame, message: err.message });
      }
      notify(err instanceof Error ? err.message : 'Google Cloud DB sign-in cancelled.', 'error');
    } finally {
      setConnectingCloudDb(false);
    }
  };

  const handleFullPageCloudSignIn = async () => {
    if (connectingCloudDb) return;
    setConnectingCloudDb(true);
    try {
      await loginWithGoogleRedirect();
    } catch (err: unknown) {
      if (err instanceof GooglePopupBlockedError) {
        setCloudPopupBlocked({ inFrame: err.inFrame, message: err.message });
      }
      notify(err instanceof Error ? err.message : 'Unable to start full-page Google sign-in.', 'error');
      setConnectingCloudDb(false);
    }
  };

  const loadNotifications = () => {
    if (!user || user.role === 'Customer') return;
    apiFetch<Record<string, unknown>[]>('/api/notifications?audience=admin')
      .then((list) => {
        if (!Array.isArray(list)) return;
        setNotifications(list);
        const validIds = new Set(list.map((n) => Number(n.id)));
        setSelectedNotifIds((prev) => prev.filter((id) => validIds.has(id)));
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!user || user.role === 'Customer') {
      return;
    }
    const q = new URLSearchParams(window.location.search);
    const t = q.get('tab') as AdminTab | null;
    if (t) setActiveTab(t);
    loadNotifications();
  }, [user]);

  useEffect(() => {
    const onCloudConnected = (ev: Event) => {
      const email = (ev as CustomEvent<{ email?: string }>).detail?.email || 'Google';
      notify(`Cloud DB connected (${email}).`, 'success');
    };
    window.addEventListener('dtb:google-cloud-connected', onCloudConnected);
    return () => window.removeEventListener('dtb:google-cloud-connected', onCloudConnected);
  }, [notify]);

  useEffect(() => {
    if (!user || (user.role !== 'Super Admin' && user.role !== 'Admin')) {
      return;
    }
    let cancelled = false;
    const reconcileStaffPersistence = async () => {
      try {
        if (isBootstrapAdmin) {
          const pendingDeletes = getPendingCloudDeletes();
          if (pendingDeletes.length > 0) {
            await deleteStaffAccountsFromCloud(pendingDeletes);
            clearPendingCloudDeletes(pendingDeletes);
          }
        }

        const staffRes = await apiFetch<{ staffMembers?: Record<string, unknown>[] }>('/api/admin/staff');
        if (cancelled) return;
        const dbMembers = Array.isArray(staffRes.staffMembers) ? staffRes.staffMembers : [];
        const dbEmails = new Set(dbMembers.map((m) => String(m.email || '').toLowerCase()));
        const dbUsernames = new Set(dbMembers.map((m) => String(m.username || '').toLowerCase()));

        const epoch = getClientAuthEpoch();
        const cleanedKey = epoch ? `dtb_cloud_staff_cleaned_${epoch}` : '';
        if (isBootstrapAdmin && cleanedKey && !localStorage.getItem(cleanedKey)) {
          if (dbMembers.length === 0 && cloudStaffAccounts.length > 0) {
            await deleteStaffAccountsFromCloud(cloudStaffAccounts.map((c) => c.staffKey));
            localStorage.setItem(cleanedKey, '1');
            return;
          }
          localStorage.setItem(cleanedKey, '1');
        }

        const deletedMap = getStaffDeletedMap();
        const invalidCloudKeys = isBootstrapAdmin
          ? cloudStaffAccounts
              .filter((c) => !validateRealGmailAddress(c.email).valid)
              .map((c) => c.staffKey)
          : [];
        if (isBootstrapAdmin && invalidCloudKeys.length > 0) {
          void deleteStaffAccountsFromCloud(invalidCloudKeys).catch(() => {});
        }
        const cloudEntries = isBootstrapAdmin
          ? cloudStaffAccounts
              .filter((c) => !(c.staffKey in deletedMap) && validateRealGmailAddress(c.email).valid)
              .map((c) => ({
                fullName: c.fullName,
                username: c.username,
                email: c.email,
                role: c.role,
                status: c.status,
                staffSnapshot: c.credentialToken,
              }))
          : [];
        if (cloudEntries.length > 0) {
          upsertAdminStaffVault(cloudEntries);
        }

        const vault = getAdminStaffVault();
        const missingSnapshots = Object.values(vault)
          .filter(
            (v) =>
              validateRealGmailAddress(v.email).valid &&
              !(v.staffKey in deletedMap) &&
              !dbEmails.has(v.email.toLowerCase()) &&
              !dbUsernames.has(v.username.toLowerCase())
          )
          .map((v) => v.staffSnapshot);

        let effectiveMembers = dbMembers;
        if (missingSnapshots.length > 0) {
          const restored = await apiFetch<{
            restoredCount: number;
            staffMembers: Record<string, unknown>[];
          }>('/api/admin/staff-members/restore', {
            method: 'POST',
            body: JSON.stringify({ snapshots: missingSnapshots }),
          });
          if (!cancelled && Array.isArray(restored.staffMembers)) {
            effectiveMembers = restored.staffMembers;
            if (restored.restoredCount > 0) {
              window.dispatchEvent(new CustomEvent('dtb:staff-synced'));
            }
          }
        }

        const mergedVaultEntries = upsertAdminStaffVault(effectiveMembers);
        if (isBootstrapAdmin && mergedVaultEntries.length > 0) {
          await syncStaffAccountsToCloud(mergedVaultEntries);
        }

        if (isBootstrapAdmin) {
          const adminVault = getAdminVault();
          if (adminVault?.adminSnapshot) {
            const cloudAdmin = await fetchAdminAccountFromCloud().catch(() => null);
            if (!cloudAdmin || cloudAdmin.credentialToken !== adminVault.adminSnapshot) {
              await syncAdminAccountToCloud({
                fullName: adminVault.fullName,
                username: adminVault.username,
                email: adminVault.email,
                adminSnapshot: adminVault.adminSnapshot,
              }).catch(() => false);
            }
          }
        }
      } catch {
        // ignore transient sync error
      }
    };

    void reconcileStaffPersistence();
    return () => {
      cancelled = true;
    };
  }, [
    user,
    isBootstrapAdmin,
    cloudStaffAccounts,
    syncStaffAccountsToCloud,
    deleteStaffAccountsFromCloud,
    fetchAdminAccountFromCloud,
    syncAdminAccountToCloud,
  ]);

  useEffect(() => {
    if (!user || (user.role !== 'Super Admin' && user.role !== 'Admin')) {
      return;
    }
    let cancelled = false;

    const reconcileCatalogAndSettings = async () => {
      try {
        // 1. Reconcile pending product cloud deletions
        if (isBootstrapAdmin) {
          const pendingProdDeletes = getPendingCatalogCloudDeletes();
          if (pendingProdDeletes.length > 0) {
            await deleteProductsFromCloudCatalog(pendingProdDeletes);
            clearPendingCatalogCloudDeletes(pendingProdDeletes);
          }
        }

        // 2. Seed catalog vault from cloud catalog (excluding explicitly deleted or locally dirty products)
        const deletedMap = getCatalogDeletedMap();
        const dirtyMap = getAdminProductDirtyMap();
        const reconcileStockMap = getAdminStockOverrides();
        const reconcileFeaturedMap = getAdminFeaturedOverrides();
        const validCloudCatalog = cloudCatalog.filter((c) => {
          const docKey = deriveProductDocId(c.productId || c.id);
          const skuKey = `sku_${deriveProductDocId(c.sku.toUpperCase())}`;
          return !(docKey in deletedMap) && !(skuKey in deletedMap);
        });
        const cleanCloudSeeds = validCloudCatalog.filter((c) => {
          const skuUpper = c.sku.trim().toUpperCase();
          const hasDirty =
            (skuUpper in dirtyMap) &&
            (!c.updatedAtMs || dirtyMap[skuUpper] >= c.updatedAtMs);
          return !hasDirty;
        });
        if (cleanCloudSeeds.length > 0) {
          upsertAdminCatalogVault(cleanCloudSeeds);
        }

        const dbProducts = await apiFetch<Record<string, unknown>[]>('/api/admin/products');
        if (cancelled) return;
        const vaultItems = getAdminCatalogVault();
        const vaultBySku = new Map(vaultItems.map((v) => [v.sku.toUpperCase(), v]));
        const dbBySku = new Map(
          dbProducts.map((p) => [String(p.sku || '').trim().toUpperCase(), p])
        );

        const cloudBySku = pickLatestCloudBySku(validCloudCatalog);
        const itemsToRestoreOrHeal = vaultItems
          .map((v) => {
            const skuUpper = v.sku.toUpperCase();
            const existing = dbBySku.get(skuUpper);
            const cloudMatch = cloudBySku.get(skuUpper);
            const hasDirty = Boolean(
              (skuUpper in dirtyMap) &&
                (!cloudMatch?.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)
            );
            const ovr = reconcileStockMap[skuUpper];
            const fOvr = reconcileFeaturedMap[skuUpper];
            const useOvr = Boolean(ovr && (!cloudMatch?.updatedAtMs || ovr.updatedAt >= cloudMatch.updatedAtMs));
            const useFeaturedOvr = Boolean(fOvr && (!cloudMatch?.updatedAtMs || fOvr.updatedAt >= cloudMatch.updatedAtMs));
            if (!existing) {
              return cloudMatch && !hasDirty ? { ...cloudMatch, syncStock: !useOvr } : v;
            }
            const dbImg = String(existing.primary_image || '').trim();
            const vaultImg = String(v.primaryImageUrl || '').trim();
            const cloudImg = String(cloudMatch?.primaryImageUrl || '').trim();
            const needsImage = Boolean(
              (vaultImg &&
                !vaultImg.startsWith('/uploads/') &&
                (!dbImg || dbImg.startsWith('/uploads/'))) ||
                (cloudMatch &&
                  !hasDirty &&
                  cloudImg &&
                  !cloudImg.startsWith('/uploads/') &&
                  dbImg !== cloudImg)
            );
            const existingSale = Number(existing.sale_price_centavos ?? 0) || 0;
            const needsCloudHeal = Boolean(
              cloudMatch &&
                !hasDirty &&
                !useOvr &&
                (Number(existing.stock_qty ?? 0) !== cloudMatch.stockQty ||
                  String(existing.status || '') !== cloudMatch.status ||
                  (!useFeaturedOvr && (Number(existing.is_featured ?? 0) === 1) !== cloudMatch.isFeatured) ||
                  String(existing.name || '') !== cloudMatch.name ||
                  (cloudMatch.priceCentavos > 0 && Number(existing.price_centavos ?? 0) !== cloudMatch.priceCentavos) ||
                  existingSale !== cloudMatch.salePriceCentavos ||
                  String(existing.model || '') !== cloudMatch.model ||
                  String(existing.warranty_info || '') !== cloudMatch.warrantyInfo ||
                  Number(existing.brand_id ?? 0) !== cloudMatch.brandId ||
                  Number(existing.category_id ?? 0) !== cloudMatch.categoryId)
            );
            if (!needsImage && !needsCloudHeal) return null;
            return {
              ...(cloudMatch && !hasDirty ? cloudMatch : v),
              ...(useFeaturedOvr && fOvr ? { isFeatured: fOvr.isFeatured } : {}),
              syncStock: Boolean(cloudMatch && !hasDirty) && !useOvr,
            };
          })
          .filter(Boolean);

        let latestProducts = dbProducts;
        if (itemsToRestoreOrHeal.length > 0) {
          const restoreRes = await apiFetch<{ restoredCount: number; healedCount: number }>(
            '/api/admin/products/restore',
            {
              method: 'POST',
              body: JSON.stringify({ items: itemsToRestoreOrHeal }),
            }
          );
          if (!cancelled && (restoreRes.restoredCount > 0 || restoreRes.healedCount > 0)) {
            latestProducts = await apiFetch<Record<string, unknown>[]>('/api/admin/products');
            window.dispatchEvent(new CustomEvent('dtb:catalog-synced'));
          }
        }

        const upsertedCatalog = upsertAdminCatalogVault(
          latestProducts
            .filter((p) => {
              const docKey = deriveProductDocId(String(p.id));
              const skuUpper = String(p.sku || '').trim().toUpperCase();
              const skuKey = `sku_${deriveProductDocId(skuUpper)}`;
              if ((docKey in deletedMap) || (skuKey in deletedMap)) return false;
              const cloudMatch = cloudBySku.get(skuUpper);
              const hasDirty = Boolean(
                (skuUpper in dirtyMap) &&
                  (!cloudMatch?.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)
              );
              if (cloudCatalogLoaded && cloudCatalog.length > 0 && !cloudMatch && !hasDirty) {
                return false;
              }
              return true;
            })
            .map((p) => {
              const skuUpper = String(p.sku || '').trim().toUpperCase();
              const cloudMatch = cloudBySku.get(skuUpper);
              const vaultMatch = vaultBySku.get(skuUpper);
              const ovr = reconcileStockMap[skuUpper];
              const fOvr = reconcileFeaturedMap[skuUpper];
              const hasDirty = Boolean(
                (skuUpper in dirtyMap) &&
                  (!cloudMatch?.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)
              );
              const useOvr = Boolean(ovr && (!cloudMatch?.updatedAtMs || ovr.updatedAt >= cloudMatch.updatedAtMs));
              const useFeaturedOvr = Boolean(fOvr && (!cloudMatch?.updatedAtMs || fOvr.updatedAt >= cloudMatch.updatedAtMs));
              const parsedCloudCats = cloudMatch
                ? (cloudMatch.categoryIdsCsv || '')
                    .split(',')
                    .map(Number)
                    .filter((n) => Number.isInteger(n) && n > 0)
                : [];
              return {
                ...p,
                ...(hasDirty && vaultMatch
                  ? {
                      name: vaultMatch.name,
                      slug: vaultMatch.slug,
                      brand_id: vaultMatch.brandId,
                      brand_name: vaultMatch.brandName,
                      category_id: vaultMatch.categoryId,
                      category_ids: vaultMatch.categoryIds,
                      category_name: vaultMatch.categoryName,
                      model: vaultMatch.model,
                      description: vaultMatch.description,
                      warranty_info: vaultMatch.warrantyInfo,
                      price_centavos: vaultMatch.priceCentavos,
                      sale_price_centavos: vaultMatch.salePriceCentavos,
                      stock_qty: vaultMatch.stockQty,
                      status: vaultMatch.status,
                      is_featured: vaultMatch.isFeatured ? 1 : 0,
                      primary_image: vaultMatch.primaryImageUrl || p.primary_image,
                    }
                  : cloudMatch
                  ? {
                      name: cloudMatch.name || p.name,
                      slug: cloudMatch.slug || p.slug,
                      brand_id: cloudMatch.brandId || p.brand_id,
                      brand_name: cloudMatch.brandName || p.brand_name,
                      category_id: cloudMatch.categoryId || parsedCloudCats[0] || p.category_id,
                      category_ids: parsedCloudCats.length > 0 ? parsedCloudCats : p.category_ids,
                      category_name: cloudMatch.categoryName || p.category_name,
                      model: cloudMatch.model ?? p.model,
                      description: cloudMatch.description ?? p.description,
                      warranty_info: cloudMatch.warrantyInfo ?? p.warranty_info,
                      price_centavos: cloudMatch.priceCentavos > 0 ? cloudMatch.priceCentavos : p.price_centavos,
                      sale_price_centavos: cloudMatch.salePriceCentavos > 0 ? cloudMatch.salePriceCentavos : null,
                      stock_qty: cloudMatch.stockQty,
                      status: cloudMatch.status,
                      is_featured: cloudMatch.isFeatured ? 1 : 0,
                      primary_image:
                        cloudMatch.primaryImageUrl && !cloudMatch.primaryImageUrl.startsWith('/uploads/')
                          ? cloudMatch.primaryImageUrl
                          : p.primary_image,
                    }
                  : {}),
                ...(useOvr && ovr
                  ? {
                      stock_qty: ovr.stockQty,
                      status: ovr.status,
                    }
                  : {}),
                ...(useFeaturedOvr && fOvr
                  ? {
                      is_featured: fOvr.isFeatured ? 1 : 0,
                    }
                  : {}),
              };
            })
        );

        if (isBootstrapAdmin && cloudCatalogLoaded && upsertedCatalog.length > 0) {
          const cloudById = new Map(cloudCatalog.map((c) => [c.productId, c]));
          const dirtyForCloud = upsertedCatalog.filter((item) => {
            const skuUpper = item.sku.trim().toUpperCase();
            const docId = deriveProductDocId(item.id ?? item.sku);
            const cloudMatch = cloudById.get(docId) || cloudBySku.get(skuUpper);
            if (!cloudMatch) return true;
            if ((skuUpper in dirtyMap) && (!cloudMatch.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)) {
              return true;
            }
            const ovr = reconcileStockMap[skuUpper];
            if (ovr && (!cloudMatch.updatedAtMs || ovr.updatedAt > cloudMatch.updatedAtMs)) {
              return true;
            }
            const fOvr = reconcileFeaturedMap[skuUpper];
            if (fOvr && (!cloudMatch.updatedAtMs || fOvr.updatedAt > cloudMatch.updatedAtMs)) {
              return true;
            }
            return Boolean(
              item.primaryImageUrl &&
                !item.primaryImageUrl.startsWith('/uploads/') &&
                (!cloudMatch.primaryImageUrl || cloudMatch.primaryImageUrl.startsWith('/uploads/'))
            );
          });
          if (dirtyForCloud.length > 0) {
            try {
              await syncProductsToCloudCatalog(dirtyForCloud);
              if (!cancelled) {
                window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
              }
            } catch (syncErr: unknown) {
              if (!cancelled) {
                notify(
                  `Pending local changes failed to sync to Cloud DB: ${
                    syncErr instanceof Error ? syncErr.message : 'Check connection and retry.'
                  }`,
                  'error'
                );
              }
            }
          }
        }

        // 3. Reconcile Store Contact, Gateway, and QR Settings
        const settingsRes = await apiFetch<{ settings: Record<string, string> }>('/api/admin/settings');
        if (cancelled) return;
        const dbSettings = settingsRes.settings || {};
        const localVaultSettings = getAdminSettingsVault()?.settings;
        const pendingSettingsSync = isSettingsPendingCloudSync();
        const dbMissingContactOrQr =
          !dbSettings.store_email &&
          !dbSettings.store_phone &&
          !dbSettings.facebook_url &&
          !dbSettings.messenger_url &&
          !dbSettings.gcash_qr_url &&
          !dbSettings.bpi_qr_url;

        if ((dbMissingContactOrQr || (cloudStoreContact && !pendingSettingsSync)) && (cloudStoreContact || localVaultSettings)) {
          const preferCloudSettings = Boolean(cloudStoreContact && !pendingSettingsSync);
          const restorePayload: Record<string, string> = {
            store_name: preferCloudSettings
              ? cloudStoreContact?.storeName || dbSettings.store_name || 'DAVAO TECH BARGAIN'
              : localVaultSettings?.store_name || dbSettings.store_name || cloudStoreContact?.storeName || 'DAVAO TECH BARGAIN',
            store_tagline: preferCloudSettings
              ? cloudStoreContact?.storeTagline ?? dbSettings.store_tagline ?? ''
              : localVaultSettings?.store_tagline || dbSettings.store_tagline || cloudStoreContact?.storeTagline || '',
            store_email: preferCloudSettings
              ? cloudStoreContact?.storeEmail ?? ''
              : localVaultSettings?.store_email || dbSettings.store_email || cloudStoreContact?.storeEmail || '',
            store_phone: preferCloudSettings
              ? cloudStoreContact?.storePhone ?? ''
              : localVaultSettings?.store_phone || dbSettings.store_phone || cloudStoreContact?.storePhone || '',
            store_address: preferCloudSettings
              ? cloudStoreContact?.storeAddress ?? ''
              : localVaultSettings?.store_address || dbSettings.store_address || cloudStoreContact?.storeAddress || '',
            facebook_url: preferCloudSettings
              ? cloudStoreContact?.facebookUrl ?? ''
              : localVaultSettings?.facebook_url || dbSettings.facebook_url || cloudStoreContact?.facebookUrl || '',
            messenger_url: preferCloudSettings
              ? cloudStoreContact?.messengerUrl ?? ''
              : localVaultSettings?.messenger_url || dbSettings.messenger_url || cloudStoreContact?.messengerUrl || '',
            shipping_mode: preferCloudSettings
              ? cloudStoreContact?.shippingMode || 'free'
              : localVaultSettings?.shipping_mode || dbSettings.shipping_mode || cloudStoreContact?.shippingMode || 'free',
            shipping_base_fee_centavos: String(
              preferCloudSettings
                ? cloudStoreContact?.shippingBaseFeeCentavos ?? '0'
                : localVaultSettings?.shipping_base_fee_centavos ?? dbSettings.shipping_base_fee_centavos ?? cloudStoreContact?.shippingBaseFeeCentavos ?? '0'
            ),
            shipping_flat_fee_centavos: String(
              preferCloudSettings
                ? cloudStoreContact?.shippingFlatFeeCentavos ?? '0'
                : localVaultSettings?.shipping_flat_fee_centavos ?? dbSettings.shipping_flat_fee_centavos ?? cloudStoreContact?.shippingFlatFeeCentavos ?? '0'
            ),
            free_shipping_threshold_centavos: String(
              preferCloudSettings
                ? cloudStoreContact?.freeShippingThresholdCentavos ?? '0'
                : localVaultSettings?.free_shipping_threshold_centavos ?? dbSettings.free_shipping_threshold_centavos ?? cloudStoreContact?.freeShippingThresholdCentavos ?? '0'
            ),
            paymongo_mode: preferCloudSettings
              ? cloudStoreContact?.paymongoMode || 'test'
              : localVaultSettings?.paymongo_mode || dbSettings.paymongo_mode || cloudStoreContact?.paymongoMode || 'test',
            gcash_enabled: preferCloudSettings && cloudStoreContact ? (cloudStoreContact.gcashEnabled ? '1' : '0') : (localVaultSettings?.gcash_enabled ?? dbSettings.gcash_enabled ?? '1'),
            gcash_mode: preferCloudSettings ? cloudStoreContact?.gcashMode || 'direct_qr' : localVaultSettings?.gcash_mode || dbSettings.gcash_mode || 'direct_qr',
            gcash_account_name: preferCloudSettings ? cloudStoreContact?.gcashAccountName ?? '' : localVaultSettings?.gcash_account_name || '',
            gcash_account_number: preferCloudSettings ? cloudStoreContact?.gcashAccountNumber ?? '' : localVaultSettings?.gcash_account_number || '',
            gcash_qr_url: preferCloudSettings ? cloudStoreContact?.gcashQrUrl ?? '' : localVaultSettings?.gcash_qr_url || '',
            gcash_instructions: preferCloudSettings ? cloudStoreContact?.gcashInstructions ?? '' : localVaultSettings?.gcash_instructions || '',
            bpi_enabled: preferCloudSettings && cloudStoreContact ? (cloudStoreContact.bpiEnabled ? '1' : '0') : (localVaultSettings?.bpi_enabled ?? dbSettings.bpi_enabled ?? '1'),
            bpi_account_name: preferCloudSettings ? cloudStoreContact?.bpiAccountName ?? '' : localVaultSettings?.bpi_account_name || '',
            bpi_account_number: preferCloudSettings ? cloudStoreContact?.bpiAccountNumber ?? '' : localVaultSettings?.bpi_account_number || '',
            bpi_qr_url: preferCloudSettings ? cloudStoreContact?.bpiQrUrl ?? '' : localVaultSettings?.bpi_qr_url || '',
            bpi_instructions: preferCloudSettings ? cloudStoreContact?.bpiInstructions ?? '' : localVaultSettings?.bpi_instructions || '',
            cod_enabled: preferCloudSettings && cloudStoreContact ? (cloudStoreContact.codEnabled ? '1' : '0') : (localVaultSettings?.cod_enabled ?? dbSettings.cod_enabled ?? '1'),
            cash_payment_enabled: preferCloudSettings && cloudStoreContact ? (cloudStoreContact.cashPaymentEnabled ? '1' : '0') : (localVaultSettings?.cash_payment_enabled ?? dbSettings.cash_payment_enabled ?? '1'),
          };
          const hasAnythingToRestore = Boolean(
            restorePayload.store_email ||
              restorePayload.store_phone ||
              restorePayload.store_address ||
              restorePayload.facebook_url ||
              restorePayload.messenger_url ||
              restorePayload.gcash_qr_url ||
              restorePayload.bpi_qr_url ||
              pendingSettingsSync
          );
          if (hasAnythingToRestore) {
            await apiFetch('/api/admin/settings', {
              method: 'PUT',
              body: JSON.stringify(restorePayload),
            });
            saveAdminSettingsVault(restorePayload);
            if (isBootstrapAdmin && pendingSettingsSync) {
              await syncStoreContactToCloud(restorePayload);
            }
            await refreshSettings();
          }
        } else if (!dbMissingContactOrQr || pendingSettingsSync) {
          const toSave = { ...(localVaultSettings || {}), ...dbSettings };
          saveAdminSettingsVault(toSave);
          if (
            isBootstrapAdmin &&
            (pendingSettingsSync ||
              !cloudStoreContact ||
              (!cloudStoreContact.facebookUrl && Boolean(dbSettings.facebook_url)) ||
              (!cloudStoreContact.messengerUrl && Boolean(dbSettings.messenger_url)) ||
              (!cloudStoreContact.storeEmail && Boolean(dbSettings.store_email)) ||
              (!cloudStoreContact.gcashQrUrl && Boolean(dbSettings.gcash_qr_url)))
          ) {
            await syncStoreContactToCloud(toSave);
          }
        }
      } catch (err: unknown) {
        if (!cancelled) {
          console.warn('Cloud catalog reconcile failed:', err);
        }
      }
    };

    void reconcileCatalogAndSettings();
    return () => {
      cancelled = true;
    };
  }, [
    user,
    isBootstrapAdmin,
    cloudCatalog,
    cloudCatalogLoaded,
    cloudStoreContact,
    syncProductsToCloudCatalog,
    deleteProductsFromCloudCatalog,
    syncStoreContactToCloud,
    refreshSettings,
  ]);

  useLiveSync(['orders', 'payments', 'inventory', 'inquiries'], loadNotifications);

  if (authRestoring) {
    return (
      <div className="min-h-screen bg-[#07090E] text-slate-300 flex items-center justify-center text-sm">
        Restoring Admin session...
      </div>
    );
  }

  if (!user || user.role === 'Customer') {
    return <AdminLoginPage />;
  }

  if (user.role !== 'Super Admin' && user.role !== 'Admin') {
    return (
      <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex items-center justify-center px-4">
        <div className="max-w-md w-full bg-[#0F131C] border border-white/12 rounded-xl p-6 sm:p-8 space-y-4 text-center">
          <Shield className="w-4 h-4 text-emerald-400 mx-auto" />
          <h1 className="font-display text-xl font-bold text-white">Admin Console Restricted</h1>
          <p className="text-xs text-slate-400">
            Your account (<strong>{user.role}</strong>) uses the dedicated Staff Operations Portal instead of the Store Admin Console.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <button
              onClick={() => navigate('/staff')}
              className="flex-1 py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500"
            >
              Open Staff Portal
            </button>
            <button
              onClick={() => {
                logoutSession();
                navigate('/admin/login');
              }}
              className="px-4 py-2.5 rounded-lg border border-white/15 text-xs text-slate-300 hover:bg-white/5"
            >
              Log Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const hasPerm = (perm: string) =>
    user.role === 'Super Admin' || user.permissions.includes('*') || user.permissions.includes(perm);

  const navItems: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }>; perm: string }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, perm: 'dashboard.view' },
    { id: 'products', label: 'Products', icon: Box, perm: 'products.manage' },
    { id: 'inventory', label: 'Inventory', icon: PackageCheck, perm: 'inventory.manage' },
    { id: 'orders', label: 'Orders', icon: ShoppingBag, perm: 'orders.manage' },
    { id: 'tracking', label: 'Live Tracking', icon: Navigation, perm: 'orders.manage' },
    { id: 'payments', label: 'Payments', icon: CreditCard, perm: 'payments.view' },
    { id: 'customers', label: 'Customers', icon: Users, perm: 'customers.manage' },
    { id: 'reports', label: 'Reports', icon: FileSpreadsheet, perm: 'reports.export' },
    { id: 'staff', label: 'Admin & Staff', icon: Shield, perm: 'staff.manage' },
    { id: 'settings', label: 'Settings', icon: Settings, perm: 'settings.manage' },
  ];

  const allowedNav = navItems.filter((n) => hasPerm(n.perm));
  const unreadCount = notifications.filter((n) => Number(n.is_read) === 0).length;
  const allNotifsSelected =
    notifications.length > 0 &&
    notifications.every((n) => selectedNotifIds.includes(Number(n.id)));

  const toggleNotifSelection = (id: number) => {
    setSelectedNotifIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllNotifs = () => {
    if (allNotifsSelected) {
      setSelectedNotifIds([]);
    } else {
      setSelectedNotifIds(
        notifications.map((n) => Number(n.id)).filter((id) => Number.isFinite(id) && id > 0)
      );
    }
  };

  const handleDeleteSingleNotif = async (id: number) => {
    if (deletingNotifs) return;
    setDeletingNotifs(true);
    try {
      await apiFetch(`/api/notifications/${id}?audience=admin`, { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => Number(n.id) !== id));
      setSelectedNotifIds((prev) => prev.filter((item) => item !== id));
      notify('Notification deleted.', 'info');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete notification.', 'error');
    } finally {
      setDeletingNotifs(false);
    }
  };

  const handleDeleteSelectedNotifs = async () => {
    if (deletingNotifs || selectedNotifIds.length === 0) return;
    setDeletingNotifs(true);
    try {
      await apiFetch('/api/notifications/delete', {
        method: 'POST',
        body: JSON.stringify({
          audience: 'admin',
          ids: selectedNotifIds,
          deleteAll: allNotifsSelected,
        }),
      });
      if (allNotifsSelected) {
        setNotifications([]);
      } else {
        const removed = new Set(selectedNotifIds);
        setNotifications((prev) => prev.filter((n) => !removed.has(Number(n.id))));
      }
      const deletedCount = selectedNotifIds.length;
      setSelectedNotifIds([]);
      notify(
        deletedCount === 1 ? 'Notification deleted.' : `Deleted ${deletedCount} notifications.`,
        'info'
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete notifications.', 'error');
    } finally {
      setDeletingNotifs(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07090E] text-[#F4F6FA] flex overflow-x-clip">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar (Sticky / Fixed Viewport Height - Non-Scrollable Menu) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 h-dvh w-60 bg-[#0B0E16] border-r border-white/10 flex flex-col shrink-0 transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-11 px-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <BrandLogoMark className="w-4 h-4" />
            <span className="font-display text-xs font-bold tracking-tight text-white">
              DTB ADMIN CONSOLE
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            aria-label="Close admin menu"
            className="lg:hidden inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>

        <nav className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 flex flex-col justify-start gap-0.5">
          {allowedNav.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setActiveTab(item.id);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'bg-[#0088FF] text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              }`}
            >
              <item.icon className="w-3 h-3 shrink-0" />
              {item.label}
            </button>
          ))}
        </nav>

        <div className="p-2.5 border-t border-white/10 space-y-1 shrink-0 bg-[#0B0E16]">
          <button
            onClick={() => {
              setSidebarOpen(false);
              navigate('/');
            }}
            className="w-full px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#12161E] text-[11px] font-medium text-slate-200 hover:text-white hover:border-[#0088FF]/50 hover:bg-white/5 inline-flex items-center justify-center gap-1.5"
          >
            <ExternalLink className="w-2.5 h-2.5 text-[#0088FF]" />
            View Storefront
          </button>
          <button
            onClick={() => {
              logoutSession();
              navigate('/admin/login');
            }}
            className="w-full px-2.5 py-1.5 rounded-lg border border-red-500/25 bg-red-500/5 text-[11px] font-medium text-red-300 hover:bg-red-500/15 inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-2.5 h-2.5" />
            Log Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-11 py-1.5 px-3 sm:px-6 border-b border-white/10 bg-[#0A0D14] flex flex-wrap items-center justify-between gap-2 sticky top-0 z-30">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              aria-label="Open admin menu"
              className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-[#0F131C] text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 shrink-0 whitespace-nowrap"
            >
              <Menu className="w-3 h-3 shrink-0" />
              <span>Menu</span>
            </button>
            <div className="text-xs text-slate-400 truncate">
              Admin /{' '}
              <span className="text-white font-semibold capitalize">{activeTab}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {firebaseUser?.emailVerified && isBootstrapAdmin ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 text-[11px] font-medium text-emerald-300 whitespace-nowrap shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                <span className="hidden sm:inline">
                  {firestoreConnected === false ? 'Cloud Connecting' : 'Cloud DB Synced'}
                </span>
                <span className="sm:hidden">Cloud</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={connectingCloudDb}
                onClick={() => void handleQuickConnectCloudDb()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#0088FF]/45 bg-[#0088FF]/10 text-[11px] font-semibold text-[#60B4FF] hover:bg-[#0088FF]/20 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#0088FF]" />
                <span>{connectingCloudDb ? 'Connecting...' : 'Connect Cloud DB'}</span>
              </button>
            )}

            <div className="hidden lg:block relative">
              <Search className="w-2.5 h-2.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Filter current table..."
                className="bg-[#0F131C] border border-white/12 rounded-lg pl-7 pr-3 py-1.5 text-xs text-white w-48 lg:w-52"
              />
            </div>

            <div className="relative">
              <button
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Admin notifications"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/15 bg-[#0F131C] text-xs font-medium text-slate-200 hover:text-white hover:bg-white/5 whitespace-nowrap shrink-0"
              >
                <Bell className="w-3 h-3 text-[#0088FF] shrink-0" />
                <span className="tabular-nums">
                  Alerts{unreadCount > 0 ? ` (${unreadCount})` : ''}
                </span>
              </button>
              {notifOpen && (
                <div className="fixed left-4 right-4 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96 bg-[#0F131C] border border-white/15 rounded-xl shadow-2xl p-3.5 sm:p-4 z-50 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                      {notifications.length > 0 && (
                        <input
                          type="checkbox"
                          checked={allNotifsSelected}
                          onChange={toggleSelectAllNotifs}
                          aria-label="Select all notifications"
                          className="rounded border-white/30 bg-[#07090E] text-[#0088FF] focus:ring-0"
                        />
                      )}
                      <span className="text-xs font-semibold text-white">
                        Admin Alerts
                        {notifications.length > 0 && (
                          <span className="text-slate-400 font-normal ml-1">
                            ({notifications.length})
                          </span>
                        )}
                      </span>
                    </label>
                    <div className="flex items-center gap-2">
                      {selectedNotifIds.length > 0 && (
                        <button
                          type="button"
                          disabled={deletingNotifs}
                          onClick={handleDeleteSelectedNotifs}
                          className="px-2 py-1 rounded border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                          {allNotifsSelected
                            ? 'Delete All'
                            : `Delete (${selectedNotifIds.length})`}
                        </button>
                      )}
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch('/api/notifications/read-all', {
                              method: 'POST',
                              body: JSON.stringify({ audience: 'admin' }),
                            });
                            loadNotifications();
                          }}
                          className="text-[11px] text-[#0088FF] hover:underline"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  </div>
                  <PushNotificationControl audience="admin" variant="panel" />
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-400 py-3 text-center">No alerts.</p>
                  ) : (
                    <div className="max-h-80 overflow-y-auto space-y-1.5 pr-0.5">
                      {notifications.map((n) => {
                        const nid = Number(n.id);
                        const isSelected = selectedNotifIds.includes(nid);
                        const isUnread = Number(n.is_read) === 0;
                        return (
                          <div
                            key={String(n.id)}
                            className={`flex items-start gap-2.5 p-2 rounded-lg border text-xs transition-colors ${
                              isSelected
                                ? 'bg-[#0088FF]/10 border-[#0088FF]/35'
                                : 'bg-[#07090E]/60 border-white/8 hover:border-white/15'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleNotifSelection(nid)}
                              aria-label={`Select notification ${String(n.title)}`}
                              className="mt-0.5 rounded border-white/30 bg-[#07090E] text-[#0088FF] focus:ring-0 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-white flex items-center gap-1.5">
                                {isUnread && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#0088FF] shrink-0" />
                                )}
                                <span className="truncate">{String(n.title)}</span>
                              </p>
                              <p className="text-slate-400 mt-0.5 break-words">{String(n.message)}</p>
                            </div>
                            <button
                              type="button"
                              disabled={deletingNotifs}
                              onClick={() => handleDeleteSingleNotif(nid)}
                              title="Delete notification"
                              aria-label={`Delete ${String(n.title)}`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/25 text-[11px] font-medium text-red-300 hover:bg-red-500/10 shrink-0 disabled:opacity-40 whitespace-nowrap"
                            >
                              <Trash2 className="w-2.5 h-2.5 shrink-0" />
                              <span>Delete</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="text-right hidden md:block">
              <p className="text-xs font-semibold text-white">{user.fullName}</p>
              <p className="text-[11px] text-[#0088FF]">{user.role}</p>
            </div>

          </div>
        </header>

        <div className="lg:hidden px-3 py-1.5 border-b border-white/8 bg-[#0A0D14]">
          <div className="relative">
            <Search className="w-2.5 h-2.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="Search products, stock, or orders..."
              className="w-full bg-[#0F131C] border border-white/12 rounded-lg pl-7 pr-3 py-1.5 text-xs text-white"
            />
          </div>
        </div>

        {!(firebaseUser?.emailVerified && isBootstrapAdmin) && (
          <div className="px-3 sm:px-6 py-2.5 bg-amber-500/10 border-b border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <p className="text-amber-200">
                <strong className="font-semibold text-amber-100">Local Device Mode:</strong>{' '}
                {cloudPopupBlocked
                  ? cloudPopupBlocked.message
                  : 'Product, stock, price & store changes save on this browser only until you connect Google Cloud DB to sync automatically across Customer & Staff devices.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {cloudPopupBlocked && isGoogleAuthInEmbeddedFrame() ? (
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/admin'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1 rounded-lg bg-amber-500 text-[#07090E] font-bold hover:bg-amber-400 inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Open in New Tab</span>
                </a>
              ) : (
                <button
                  type="button"
                  disabled={connectingCloudDb}
                  onClick={() => void handleFullPageCloudSignIn()}
                  className="px-3 py-1 rounded-lg border border-amber-400/50 bg-amber-500/15 text-amber-100 font-semibold hover:bg-amber-500/25 disabled:opacity-50"
                >
                  Use Full-Page Sign-In
                </button>
              )}
              <button
                type="button"
                disabled={connectingCloudDb}
                onClick={() => void handleQuickConnectCloudDb()}
                className="px-3 py-1 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB] disabled:opacity-50 shrink-0"
              >
                {connectingCloudDb ? 'Connecting...' : 'Connect Cloud DB'}
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto min-w-0">
          {activeTab === 'overview' && <AdminOverviewModule onNavigateTab={setActiveTab} />}
          {activeTab === 'products' && (
            <AdminProductsModule
              searchFilter={globalSearch}
              onConnectCloudDb={handleQuickConnectCloudDb}
              connectingCloudDb={connectingCloudDb}
            />
          )}
          {activeTab === 'inventory' && (
            <AdminInventoryModule
              searchFilter={globalSearch}
              onConnectCloudDb={handleQuickConnectCloudDb}
              connectingCloudDb={connectingCloudDb}
            />
          )}
          {activeTab === 'orders' && (
            <AdminOrdersModule
              searchFilter={globalSearch}
              onOpenTracking={(orderNumber) => {
                if (orderNumber) setFocusedTrackingOrderNumber(orderNumber);
                setActiveTab('tracking');
              }}
            />
          )}
          {activeTab === 'tracking' && (
            <AdminTrackingModule
              searchFilter={globalSearch}
              focusedOrderNumber={focusedTrackingOrderNumber}
            />
          )}
          {activeTab === 'payments' && (
            <AdminPaymentsModule
              canVerify={hasPerm('payments.verify')}
              canRefund={hasPerm('payments.refund')}
            />
          )}
          {activeTab === 'customers' && <AdminCustomersModule />}
          {activeTab === 'reports' && <AdminReportsModule />}
          {activeTab === 'staff' && <AdminStaffModule />}
          {activeTab === 'settings' && <AdminSettingsModule />}
        </main>
      </div>
    </div>
  );
}

function AdminOverviewModule({ onNavigateTab }: { onNavigateTab: (t: AdminTab) => void }) {
  const { cloudOrders, cloudPayments, cloudCatalog } = useFirebase();
  const [sqlOverview, setSqlOverview] = useState<{
    kpis: Record<string, number>;
    charts: {
      dailySales: { period: string; revenue_centavos: number; order_count: number }[];
      weeklySales: { period: string; revenue_centavos: number; order_count: number }[];
      monthlySales: { period: string; revenue_centavos: number; order_count: number }[];
      yearlySales: { period: string; revenue_centavos: number; order_count: number }[];
    };
    recentOrders: Record<string, unknown>[];
    recentPayments: Record<string, unknown>[];
    topProducts: Record<string, unknown>[];
    inventoryAlerts: Record<string, unknown>[];
  } | null>(null);
  const [sqlLoaded, setSqlLoaded] = useState(false);
  const [chartHorizon, setChartHorizon] = useState<'dailySales' | 'weeklySales' | 'monthlySales' | 'yearlySales'>('dailySales');

  const loadOverview = () => {
    apiFetch<typeof sqlOverview>('/api/admin/overview')
      .then((res) => {
        setSqlOverview(res);
        setSqlLoaded(true);
      })
      .catch(() => {
        setSqlLoaded(true);
      });
  };

  useEffect(() => {
    loadOverview();
  }, []);

  useLiveSync(['products', 'inventory', 'orders', 'payments'], loadOverview);

  const overview = useMemo(() => {
    if (!sqlLoaded && cloudOrders.length === 0 && cloudCatalog.length === 0 && cloudPayments.length === 0) {
      return null;
    }

    const mergedOrders = mergeAdminOrdersWithCloud(sqlOverview?.recentOrders || [], cloudOrders);
    const hasMoreCloudOrders = cloudOrders.length > Number(sqlOverview?.kpis?.totalOrders || 0);

    const paymentMap = new Map<string, Record<string, unknown>>();
    for (const p of sqlOverview?.recentPayments || []) {
      const ref = String(p.transaction_ref || p.order_number || p.id || '');
      if (ref) paymentMap.set(ref, p);
    }
    for (const cp of cloudPayments as CloudPaymentRecord[]) {
      const ref = cp.transactionRef || cp.orderNumber || cp.paymentId;
      if (!ref || paymentMap.has(ref)) continue;
      paymentMap.set(ref, {
        id: cp.paymentId,
        transaction_ref: cp.transactionRef,
        order_number: cp.orderNumber,
        customer_name: cp.customerName,
        payment_method: cp.paymentMethod,
        amount_centavos: cp.amountCentavos,
        status: cp.status,
        created_at: cp.createdAtIso,
      });
    }
    const mergedPaymentsList = Array.from(paymentMap.values()).sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );

    const paidOrders = cloudOrders.filter(
      (o) =>
        o.paymentStatus === 'Paid' ||
        o.orderStatus === 'Delivered' ||
        o.orderStatus === 'Paid' ||
        o.orderStatus === 'Processing'
    );
    const cloudRevenueCentavos = paidOrders.reduce((s, o) => s + Number(o.totalCentavos || 0), 0);
    const cloudCustomerCount = new Set(
      cloudOrders.map((o) => String(o.customerEmail || '').trim().toLowerCase()).filter(Boolean)
    ).size;
    const cloudUnitsSold = paidOrders.reduce((sum, o) => {
      const items = parseAdminCloudItemsJson(o.itemsJson);
      return sum + items.reduce((q, it) => q + Number(it.quantity || 1), 0);
    }, 0);

    const kpis: Record<string, number> =
      sqlOverview && !hasMoreCloudOrders && Number(sqlOverview.kpis.totalProducts || 0) >= cloudCatalog.length
        ? sqlOverview.kpis
        : {
            totalRevenueCentavos: Math.max(
              Number(sqlOverview?.kpis?.totalRevenueCentavos || 0),
              cloudRevenueCentavos
            ),
            totalOrders: Math.max(Number(sqlOverview?.kpis?.totalOrders || 0), cloudOrders.length),
            totalCustomers: Math.max(
              Number(sqlOverview?.kpis?.totalCustomers || 0),
              cloudCustomerCount
            ),
            totalProducts: Math.max(
              Number(sqlOverview?.kpis?.totalProducts || 0),
              cloudCatalog.length
            ),
            totalUnitsSold: Math.max(
              Number(sqlOverview?.kpis?.totalUnitsSold || 0),
              cloudUnitsSold
            ),
            pendingOrders: Math.max(
              Number(sqlOverview?.kpis?.pendingOrders || 0),
              cloudOrders.filter(
                (o) => !['Delivered', 'Cancelled', 'Refunded'].includes(o.orderStatus)
              ).length
            ),
            pendingPayments: Math.max(
              Number(sqlOverview?.kpis?.pendingPayments || 0),
              cloudPayments.filter((p) => p.status === 'Pending').length
            ),
            successfulPayments: Math.max(
              Number(sqlOverview?.kpis?.successfulPayments || 0),
              cloudPayments.filter((p) => p.status === 'Paid').length
            ),
            failedPayments: Math.max(
              Number(sqlOverview?.kpis?.failedPayments || 0),
              cloudPayments.filter((p) => p.status === 'Failed').length
            ),
            lowStockProducts: Math.max(
              Number(sqlOverview?.kpis?.lowStockProducts || 0),
              cloudCatalog.filter((c) => Number(c.stockQty) <= 5).length
            ),
          };

    const buildSeries = (keyFn: (iso: string) => string) => {
      const map = new Map<string, { period: string; revenue_centavos: number; order_count: number }>();
      for (const o of cloudOrders) {
        if (o.orderStatus === 'Cancelled' || o.orderStatus === 'Refunded') continue;
        const period = keyFn(o.createdAtIso || new Date().toISOString());
        const existing = map.get(period) || { period, revenue_centavos: 0, order_count: 0 };
        existing.revenue_centavos += Number(o.totalCentavos || 0);
        existing.order_count += 1;
        map.set(period, existing);
      }
      return Array.from(map.values()).sort((a, b) => a.period.localeCompare(b.period));
    };

    const useCloudCharts = !sqlOverview || hasMoreCloudOrders || (sqlOverview.charts.dailySales || []).length === 0;
    const charts = useCloudCharts
      ? {
          dailySales: buildSeries((iso) => iso.slice(0, 10)),
          weeklySales: buildSeries((iso) => {
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
            const jan1 = new Date(d.getFullYear(), 0, 1);
            const wk = Math.ceil((((d.getTime() - jan1.getTime()) / 86400000) + jan1.getDay() + 1) / 7);
            return `${d.getFullYear()}-W${String(wk).padStart(2, '0')}`;
          }),
          monthlySales: buildSeries((iso) => iso.slice(0, 7)),
          yearlySales: buildSeries((iso) => iso.slice(0, 4)),
        }
      : sqlOverview.charts;

    const topProductMap = new Map<string, Record<string, unknown>>();
    for (const tp of sqlOverview?.topProducts || []) {
      topProductMap.set(String(tp.sku || tp.product_name), tp);
    }
    if (topProductMap.size === 0) {
      for (const o of paidOrders) {
        for (const it of parseAdminCloudItemsJson(o.itemsJson)) {
          const skuKey = String(it.sku || it.product_name || '');
          if (!skuKey) continue;
          const prev = topProductMap.get(skuKey) || {
            sku: skuKey,
            product_name: String(it.product_name || skuKey),
            units_sold: 0,
            revenue_centavos: 0,
          };
          prev.units_sold = Number(prev.units_sold || 0) + Number(it.quantity || 1);
          prev.revenue_centavos =
            Number(prev.revenue_centavos || 0) + Number(it.line_total_centavos || 0);
          topProductMap.set(skuKey, prev);
        }
      }
    }

    const alertMap = new Map<string, Record<string, unknown>>();
    const cloudBySkuOverview = new Map(
      (cloudCatalog as CloudCatalogProduct[]).map((c) => [c.sku.trim().toUpperCase(), c])
    );
    for (const al of sqlOverview?.inventoryAlerts || []) {
      const skuKey = String(al.sku || al.id || al.name).trim().toUpperCase();
      const cloudMatch = cloudBySkuOverview.get(skuKey);
      const effectiveQty = cloudMatch ? Number(cloudMatch.stockQty) : Number(al.stock_qty ?? 0);
      if (effectiveQty <= 5) {
        alertMap.set(skuKey, { ...al, stock_qty: effectiveQty });
      }
    }
    for (const c of cloudCatalog as CloudCatalogProduct[]) {
      const skuKey = c.sku.trim().toUpperCase();
      if (Number(c.stockQty) <= 5 && !alertMap.has(skuKey)) {
        alertMap.set(skuKey, {
          id: c.productId,
          sku: c.sku,
          name: c.name,
          stock_qty: c.stockQty,
        });
      }
    }

    return {
      kpis,
      charts,
      recentOrders: mergedOrders.slice(0, 8),
      recentPayments: mergedPaymentsList.slice(0, 8),
      topProducts: Array.from(topProductMap.values())
        .sort((a, b) => Number(b.revenue_centavos || 0) - Number(a.revenue_centavos || 0))
        .slice(0, 6),
      inventoryAlerts: Array.from(alertMap.values()).slice(0, 8),
    };
  }, [sqlLoaded, sqlOverview, cloudOrders, cloudPayments, cloudCatalog]);

  if (!overview) {
    return <div className="text-sm text-slate-400">Loading real-time store metrics...</div>;
  }

  const k = overview.kpis;
  const chartData = (overview.charts[chartHorizon] || []).map((pt) => ({
    period: pt.period,
    revenuePhp: Math.round(pt.revenue_centavos / 100),
    orders: pt.order_count,
  }));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Operations Overview
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Live metrics aggregated from centralized order, payment, and inventory database tables.
          </p>
        </div>
      </div>

      {/* 10 Core KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total Revenue', val: formatPHP(k.totalRevenueCentavos) },
          { label: 'Total Orders', val: String(k.totalOrders) },
          { label: 'Total Customers', val: String(k.totalCustomers) },
          { label: 'Total Products', val: String(k.totalProducts) },
          { label: 'Units Sold (Paid)', val: String(k.totalUnitsSold) },
          { label: 'Pending Orders', val: String(k.pendingOrders) },
          { label: 'Pending Payments', val: String(k.pendingPayments) },
          { label: 'Successful Payments', val: String(k.successfulPayments) },
          { label: 'Failed Transactions', val: String(k.failedPayments) },
          { label: 'Low Stock Alerts', val: String(k.lowStockProducts) },
        ].map((card) => (
          <div key={card.label} className="bg-[#0F131C] border border-white/10 rounded-xl p-4">
            <p className="text-xs text-slate-400">{card.label}</p>
            <p className="font-mono text-lg sm:text-xl font-bold tabular-nums text-white mt-1.5">
              {card.val}
            </p>
          </div>
        ))}
      </div>

      {/* Sales Chart (Daily / Weekly / Monthly / Yearly) */}
      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-3 h-3 text-[#0088FF]" />
            <h2 className="font-display text-base font-semibold text-white">
              Revenue Analytics (PHP)
            </h2>
          </div>
          <div className="inline-flex p-1 bg-[#07090E] border border-white/10 rounded-lg">
            {[
              { id: 'dailySales', label: 'Daily' },
              { id: 'weeklySales', label: 'Weekly' },
              { id: 'monthlySales', label: 'Monthly' },
              { id: 'yearlySales', label: 'Yearly' },
            ].map((h) => (
              <button
                key={h.id}
                onClick={() => setChartHorizon(h.id as typeof chartHorizon)}
                className={`px-3 py-1 rounded text-xs font-medium ${
                  chartHorizon === h.id ? 'bg-[#0088FF] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {h.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
              <XAxis dataKey="period" stroke="#94A3B8" fontSize={12} />
              <YAxis stroke="#94A3B8" fontSize={12} />
              <Tooltip
                contentStyle={{ backgroundColor: '#0F131C', border: '1px solid rgba(255,255,255,0.12)' }}
              />
              <Area
                type="monotone"
                dataKey="revenuePhp"
                stroke="#0088FF"
                fill="#0088FF"
                fillOpacity={0.18}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Recent Orders & Payments + Top Products & Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-white">Recent Orders</h3>
            <div className="flex items-center gap-3">
              <button
                onClick={() => onNavigateTab('tracking')}
                className="text-xs text-[#00B14F] hover:underline font-medium"
              >
                Live Tracking →
              </button>
              <button onClick={() => onNavigateTab('orders')} className="text-xs text-[#0088FF] hover:underline">
                Manage Orders
              </button>
            </div>
          </div>
          {overview.recentOrders.map((o, idx) => (
            <div key={String(o.order_number || o.id || idx)} className="flex justify-between text-xs border-t border-white/8 pt-2.5">
              <div>
                <p className="font-mono text-white">
                  {String(o.order_number)}
                  {Number(o.is_simulated) === 1 ? ' (Simulated)' : ''}
                </p>
                <p className="text-slate-400">{String(o.customer_name)} · {String(o.order_status)}</p>
              </div>
              <span className="font-mono tabular-nums text-white">{formatPHP(Number(o.total_centavos))}</span>
            </div>
          ))}
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Recent PayMongo Payments</h3>
            <button onClick={() => onNavigateTab('payments')} className="text-xs text-[#0088FF] hover:underline">
              View Ledger
            </button>
          </div>
          {overview.recentPayments.map((p, idx) => (
            <div key={String(p.transaction_ref || p.order_number || p.id || idx)} className="flex justify-between text-xs border-t border-white/8 pt-2.5">
              <div>
                <p className="font-mono text-white">{String(p.transaction_ref)}</p>
                <p className="text-slate-400">
                  {String(p.payment_method)} · {String(p.status)}
                </p>
              </div>
              <span className="font-mono tabular-nums text-white">{formatPHP(Number(p.amount_centavos))}</span>
            </div>
          ))}
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Top-Selling Products</h3>
          {overview.topProducts.map((tp, idx) => (
            <div key={String(tp.sku || tp.product_name || idx)} className="flex justify-between text-xs border-t border-white/8 pt-2.5">
              <div>
                <p className="text-white font-medium">{String(tp.product_name)}</p>
                <p className="font-mono text-slate-400">{String(tp.sku)} · {String(tp.units_sold)} sold</p>
              </div>
              <span className="font-mono tabular-nums text-[#0088FF]">
                {formatPHP(Number(tp.revenue_centavos))}
              </span>
            </div>
          ))}
        </div>

        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Inventory Alerts</h3>
            <button onClick={() => onNavigateTab('inventory')} className="text-xs text-[#0088FF] hover:underline">
              Restock Now
            </button>
          </div>
          {overview.inventoryAlerts.length === 0 ? (
            <p className="text-xs text-slate-400">All SKUs are above low-stock thresholds.</p>
          ) : (
            overview.inventoryAlerts.map((al, idx) => (
              <div key={String(al.sku || al.id || al.name || idx)} className="flex justify-between text-xs border-t border-white/8 pt-2.5">
                <span className="text-slate-200">{String(al.name)}</span>
                <span className="font-mono text-amber-400 tabular-nums">
                  {String(al.stock_qty)} left
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

const OFFICIAL_CATEGORY_GROUPS = [
  'LAPTOPS',
  'DESKTOP',
  'PARTS & OTHERS',
  'MONITORS & ACCESSORIES',
] as const;

function AdminProductsModule({
  searchFilter,
  onConnectCloudDb,
  connectingCloudDb,
}: {
  searchFilter: string;
  onConnectCloudDb?: () => Promise<void>;
  connectingCloudDb?: boolean;
}) {
  const { categories, refreshCategories, brands, notify, settings, refreshSettings } = useApp();
  const {
    isBootstrapAdmin,
    cloudCatalog,
    cloudCatalogLoaded,
    syncSingleProductToCloudCatalog,
    syncProductsToCloudCatalog,
    deleteProductsFromCloudCatalog,
    syncCategoriesToCloud,
    deleteCategoryFromCloud,
    syncStoreContactToCloud,
  } = useFirebase();
  const [sqlProducts, setSqlProducts] = useState<Record<string, unknown>[]>([]);
  const [stockRevision, setStockRevision] = useState(0);
  const [syncingPending, setSyncingPending] = useState(false);
  const [featuredFilter, setFeaturedFilter] = useState<'all' | 'featured' | 'standard'>('all');
  const [togglingFeaturedSku, setTogglingFeaturedSku] = useState<string | null>(null);

  const [shippingMode, setShippingMode] = useState<'free' | 'distance' | 'flat'>(() =>
    settings.shipping_mode === 'flat'
      ? 'flat'
      : settings.shipping_mode === 'distance'
      ? 'distance'
      : 'free'
  );
  const [baseShippingFeePeso, setBaseShippingFeePeso] = useState(() =>
    String(Number(settings.shipping_base_fee_centavos ?? '0') / 100)
  );
  const [shippingFeePeso, setShippingFeePeso] = useState(() =>
    String(Number(settings.shipping_flat_fee_centavos ?? '0') / 100)
  );
  const [freeThresholdPeso, setFreeThresholdPeso] = useState(() =>
    String(Number(settings.free_shipping_threshold_centavos ?? '0') / 100)
  );
  const [savingShippingFee, setSavingShippingFee] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingCloudId, setEditingCloudId] = useState<string | null>(null);
  const [deletingProductId, setDeletingProductId] = useState<number | string | null>(null);

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatGroup, setNewCatGroup] = useState<string>(OFFICIAL_CATEGORY_GROUPS[0]);
  const [savingCat, setSavingCat] = useState(false);
  const [editingCatId, setEditingCatId] = useState<number | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [editingCatGroup, setEditingCatGroup] = useState<string>(OFFICIAL_CATEGORY_GROUPS[0]);
  const [deletingCatId, setDeletingCatId] = useState<number | null>(null);

  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [brandId, setBrandId] = useState(1);
  const [categoryIds, setCategoryIds] = useState<number[]>([]);
  const [catPickerOpen, setCatPickerOpen] = useState(false);
  const [model, setModel] = useState('');
  const [pricePeso, setPricePeso] = useState('');
  const [salePricePeso, setSalePricePeso] = useState('');
  const [stockQty, setStockQty] = useState('10');
  const [warrantyInfo, setWarrantyInfo] = useState('1 Year Local Distributor Warranty');
  const [status, setStatus] = useState('Active');
  const [isFeatured, setIsFeatured] = useState(false);
  const [imageUrl, setImageUrl] = useState('/src/assets/images/gpu_flagship_card_1796350820485.jpg');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [description, setDescription] = useState('');

  const cloudCatalogRef = useRef(cloudCatalog);
  cloudCatalogRef.current = cloudCatalog;

  const resolveBestImageForProduct = (p: Record<string, unknown>): string => {
    const raw = String(p.primary_image || '').trim();
    if (raw && !raw.startsWith('/uploads/')) return raw;
    const skuUpper = String(p.sku || '').trim().toUpperCase();
    const vaultMatch = getAdminCatalogVault().find(
      (v) => v.sku.toUpperCase() === skuUpper || String(v.id ?? '') === String(p.id ?? '')
    );
    if (vaultMatch?.primaryImageUrl && !vaultMatch.primaryImageUrl.startsWith('/uploads/')) {
      return vaultMatch.primaryImageUrl;
    }
    const cloudMatch = cloudCatalogRef.current.find(
      (c) => c.sku.toUpperCase() === skuUpper || c.productId === deriveProductDocId(String(p.id ?? ''))
    );
    if (cloudMatch?.primaryImageUrl && !cloudMatch.primaryImageUrl.startsWith('/uploads/')) {
      return cloudMatch.primaryImageUrl;
    }
    return raw;
  };

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/admin/products')
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        const cloudBySku = pickLatestCloudBySku(cloudCatalogRef.current);
        const dirtyMap = getAdminProductDirtyMap();
        const adminStockMap = getAdminStockOverrides();
        const adminFeaturedMap = getAdminFeaturedOverrides();
        const healed = rows.map((r) => {
          const skuUpper = String(r.sku || '').trim().toUpperCase();
          const bestImg = resolveBestImageForProduct(r);
          const cloudMatch = skuUpper ? cloudBySku.get(skuUpper) : undefined;
          const hasDirty = Boolean(
            skuUpper &&
              (skuUpper in dirtyMap) &&
              (!cloudMatch?.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)
          );
          const ovr = skuUpper ? adminStockMap[skuUpper] : undefined;
          const fOvr = skuUpper ? adminFeaturedMap[skuUpper] : undefined;
          const useOvr = Boolean(ovr && (!cloudMatch?.updatedAtMs || ovr.updatedAt >= cloudMatch.updatedAtMs));
          const useFeaturedOvr = Boolean(
            fOvr && (!cloudMatch?.updatedAtMs || fOvr.updatedAt >= cloudMatch.updatedAtMs)
          );
          const parsedCloudCats = cloudMatch
            ? (cloudMatch.categoryIdsCsv || '')
                .split(',')
                .map(Number)
                .filter((n) => Number.isInteger(n) && n > 0)
            : [];
          return {
            ...r,
            ...(bestImg && bestImg !== String(r.primary_image || '') ? { primary_image: bestImg } : {}),
            ...(cloudMatch && !hasDirty
              ? {
                  name: cloudMatch.name || r.name,
                  slug: cloudMatch.slug || r.slug,
                  brand_id: cloudMatch.brandId || r.brand_id,
                  brand_name: cloudMatch.brandName || r.brand_name,
                  category_id: cloudMatch.categoryId || parsedCloudCats[0] || r.category_id,
                  category_ids: parsedCloudCats.length > 0 ? parsedCloudCats : r.category_ids,
                  category_name: cloudMatch.categoryName || r.category_name,
                  model: cloudMatch.model ?? r.model,
                  description: cloudMatch.description ?? r.description,
                  warranty_info: cloudMatch.warrantyInfo ?? r.warranty_info,
                  price_centavos: cloudMatch.priceCentavos > 0 ? cloudMatch.priceCentavos : r.price_centavos,
                  sale_price_centavos: cloudMatch.salePriceCentavos > 0 ? cloudMatch.salePriceCentavos : null,
                  stock_qty: cloudMatch.stockQty,
                  status: cloudMatch.status,
                  is_featured: cloudMatch.isFeatured ? 1 : 0,
                  primary_image:
                    cloudMatch.primaryImageUrl && !cloudMatch.primaryImageUrl.startsWith('/uploads/')
                      ? cloudMatch.primaryImageUrl
                      : bestImg || r.primary_image,
                }
              : {}),
            ...(useOvr && ovr
              ? {
                  stock_qty: ovr.stockQty,
                  status: ovr.status,
                }
              : {}),
            ...(useFeaturedOvr && fOvr
              ? {
                  is_featured: fOvr.isFeatured ? 1 : 0,
                }
              : {}),
          };
        });
        setSqlProducts(healed);
        upsertAdminCatalogVault(healed);
      })
      .catch(() => {});
  };

  const products = useMemo(() => {
    const deletedMap = getCatalogDeletedMap();
    const dirtyMap = getAdminProductDirtyMap();
    const adminStockMap = getAdminStockOverrides();
    const adminFeaturedMap = getAdminFeaturedOverrides();
    const cloudSyncedActive = cloudCatalogLoaded && cloudCatalog.length > 0;
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);
    const bySku = new Map<string, Record<string, unknown>>();
    for (const p of sqlProducts) {
      const skuUpper = String(p.sku || '').trim().toUpperCase();
      if (!skuUpper) continue;
      const docKey = deriveProductDocId(String(p.id));
      const skuKey = `sku_${deriveProductDocId(skuUpper)}`;
      if ((docKey in deletedMap) || (skuKey in deletedMap)) continue;
      const cloudMatch = cloudBySku.get(skuUpper);
      const hasDirty = Boolean(
        (skuUpper in dirtyMap) &&
          (!cloudMatch?.updatedAtMs || dirtyMap[skuUpper] >= cloudMatch.updatedAtMs)
      );
      if (cloudSyncedActive && !cloudMatch && !hasDirty) continue;
      bySku.set(skuUpper, p);
    }
    for (const c of cloudCatalog) {
      const docKey = deriveProductDocId(c.productId || c.id);
      const skuUpper = String(c.sku || '').trim().toUpperCase();
      const skuKey = `sku_${deriveProductDocId(skuUpper)}`;
      if ((docKey in deletedMap) || (skuKey in deletedMap)) continue;
      const existingSql = skuUpper ? bySku.get(skuUpper) : undefined;
      const hasDirty = Boolean(
        skuUpper &&
          (skuUpper in dirtyMap) &&
          (!c.updatedAtMs || dirtyMap[skuUpper] >= c.updatedAtMs)
      );
      const numericId = Number(c.productId);
      const parsedIds = (c.categoryIdsCsv || '')
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (existingSql) {
        if (hasDirty) {
          bySku.set(skuUpper, { ...existingSql, cloud_id: c.productId });
          continue;
        }
        const bestImg =
          c.primaryImageUrl && !c.primaryImageUrl.startsWith('/uploads/')
            ? c.primaryImageUrl
            : existingSql.primary_image;
        bySku.set(skuUpper, {
          ...existingSql,
          cloud_id: c.productId,
          name: c.name || existingSql.name,
          slug: c.slug || existingSql.slug,
          brand_id: c.brandId || existingSql.brand_id,
          brand_name: c.brandName || existingSql.brand_name,
          category_id: c.categoryId || parsedIds[0] || existingSql.category_id,
          category_ids: parsedIds.length > 0 ? parsedIds : existingSql.category_ids,
          category_name: c.categoryName || existingSql.category_name,
          model: c.model ?? existingSql.model,
          description: c.description ?? existingSql.description,
          warranty_info: c.warrantyInfo ?? existingSql.warranty_info,
          stock_qty: c.stockQty,
          status: c.status,
          is_featured: c.isFeatured ? 1 : 0,
          price_centavos: c.priceCentavos > 0 ? c.priceCentavos : existingSql.price_centavos,
          sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
          primary_image: bestImg,
        });
        continue;
      }
      bySku.set(skuUpper || c.productId, {
        id: Number.isFinite(numericId) && numericId > 0 ? numericId : c.productId,
        cloud_id: c.productId,
        name: c.name,
        slug: c.slug,
        sku: c.sku,
        brand_id: c.brandId || 1,
        brand_name: c.brandName || 'Davao Tech Bargain',
        category_id: c.categoryId || parsedIds[0] || 1,
        category_ids: parsedIds.length > 0 ? parsedIds : [c.categoryId || 1],
        category_name: c.categoryName || 'Hardware',
        model: c.model,
        description: c.description,
        warranty_info: c.warrantyInfo,
        price_centavos: c.priceCentavos,
        sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
        stock_qty: c.stockQty,
        status: c.status,
        is_featured: c.isFeatured ? 1 : 0,
        primary_image: c.primaryImageUrl,
      });
    }

    const cloudUpdatedBySku = new Map(
      Array.from(cloudBySku.entries()).map(([k, v]) => [k, v.updatedAtMs || 0])
    );
    for (const [skuKey, entry] of bySku.entries()) {
      const ovr = adminStockMap[skuKey];
      const fOvr = adminFeaturedMap[skuKey];
      const cloudTs = cloudUpdatedBySku.get(skuKey) || 0;
      const useStock = Boolean(ovr && (!cloudTs || ovr.updatedAt >= cloudTs));
      const useFeatured = Boolean(fOvr && (!cloudTs || fOvr.updatedAt >= cloudTs));
      if (!useStock && !useFeatured) continue;
      const curStatus = String(entry.status || 'Active');
      const nextStatus =
        useStock && ovr
          ? curStatus === 'Inactive'
            ? 'Inactive'
            : ovr.stockQty <= 0
            ? 'Out of Stock'
            : 'Active'
          : curStatus;
      bySku.set(skuKey, {
        ...entry,
        ...(useStock && ovr ? { stock_qty: ovr.stockQty, status: nextStatus } : {}),
        ...(useFeatured && fOvr ? { is_featured: fOvr.isFeatured ? 1 : 0 } : {}),
      });
    }
    return Array.from(bySku.values());
  }, [sqlProducts, cloudCatalog, cloudCatalogLoaded, stockRevision]);

  useEffect(() => {
    load();
    apiFetch<{ settings: Record<string, string> }>('/api/admin/settings')
      .then((res) => {
        if (!res?.settings) return;
        setShippingMode(
          res.settings.shipping_mode === 'flat'
            ? 'flat'
            : res.settings.shipping_mode === 'distance'
            ? 'distance'
            : 'free'
        );
        setBaseShippingFeePeso(
          String(Number(res.settings.shipping_base_fee_centavos ?? '0') / 100)
        );
        setShippingFeePeso(
          String(Number(res.settings.shipping_flat_fee_centavos ?? '0') / 100)
        );
        setFreeThresholdPeso(
          String(Number(res.settings.free_shipping_threshold_centavos ?? '0') / 100)
        );
      })
      .catch(() => {});

    const onSynced = () => load();
    const onStockUpdated = () => setStockRevision((r) => r + 1);
    window.addEventListener('dtb:catalog-synced', onSynced);
    window.addEventListener('dtb:stock-updated', onStockUpdated);
    return () => {
      window.removeEventListener('dtb:catalog-synced', onSynced);
      window.removeEventListener('dtb:stock-updated', onStockUpdated);
    };
  }, []);

  useLiveSync(['products', 'inventory'], load);

  const handleSaveShippingRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingShippingFee(true);
    try {
      const shippingPayload = {
        shipping_mode: shippingMode,
        shipping_base_fee_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(baseShippingFeePeso) || 0) * 100)
        ),
        shipping_flat_fee_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(shippingFeePeso) || 0) * 100)
        ),
        free_shipping_threshold_centavos: String(
          shippingMode === 'free' ? 0 : Math.round(Math.max(0, Number(freeThresholdPeso) || 0) * 100)
        ),
      };
      let res: { settings?: Record<string, string> } = {};
      try {
        res = await apiFetch<{ settings?: Record<string, string> }>('/api/admin/settings', {
          method: 'PUT',
          body: JSON.stringify(shippingPayload),
        });
      } catch {
        // Vercel serverless SQLite may cold-start; persist via vault + Firestore Cloud DB
      }
      const mergedSnapshot: Record<string, string> = {
        ...(getAdminSettingsVault()?.settings || {}),
        ...(Object.fromEntries(
          Object.entries(settings).map(([k, v]) => [k, String(v ?? '')])
        ) as Record<string, string>),
        ...(res.settings || {}),
        ...shippingPayload,
      };
      saveAdminSettingsVault(mergedSnapshot);
      markSettingsPendingCloudSync(true);
      let syncedCloud = false;
      let cloudErrText = '';
      if (isBootstrapAdmin) {
        try {
          syncedCloud = await syncStoreContactToCloud(mergedSnapshot);
          if (syncedCloud) markSettingsPendingCloudSync(false);
        } catch (cloudErr: unknown) {
          cloudErrText = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync error';
        }
      }
      await refreshSettings();
      broadcastLiveSync(['settings', 'payments'], 'admin');
      if (syncedCloud) {
        notify('Shipping fee settings saved & synced to all devices.', 'success');
      } else if (isBootstrapAdmin) {
        notify(`Saved locally, but Cloud DB sync failed: ${cloudErrText || 'Please try again.'}`, 'info');
      } else {
        notify('Shipping saved locally only. Click "Connect Cloud DB" to sync other devices.', 'info');
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to save shipping settings.', 'error');
    } finally {
      setSavingShippingFee(false);
    }
  };

  const toggleCategoryId = (cid: number) => {
    setCategoryIds((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid]
    );
  };

  const openCreate = () => {
    setEditingId(null);
    setEditingCloudId(null);
    setName('');
    setSku('');
    setBrandId(brands[0]?.id || 1);
    setCategoryIds(categories[0] ? [categories[0].id] : []);
    setCatPickerOpen(false);
    setModel('');
    setPricePeso('');
    setSalePricePeso('');
    setStockQty('10');
    setWarrantyInfo('1 Year Local Distributor Warranty');
    setStatus('Active');
    setIsFeatured(false);
    setImageUrl('/src/assets/images/gpu_flagship_card_1796350820485.jpg');
    setUploadingImage(false);
    setDescription('');
    setModalOpen(true);
  };

  const openEdit = (p: Record<string, unknown>) => {
    const numId = Number(p.id);
    setEditingId(Number.isFinite(numId) && numId > 0 ? numId : null);
    setEditingCloudId(p.cloud_id ? String(p.cloud_id) : null);
    setName(String(p.name));
    setSku(String(p.sku));
    setBrandId(Number(p.brand_id));
    const parsedIds =
      Array.isArray(p.category_ids) && p.category_ids.length > 0
        ? p.category_ids.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : p.category_id
        ? [Number(p.category_id)]
        : [];
    setCategoryIds(parsedIds);
    setCatPickerOpen(false);
    setModel(String(p.model || ''));
    setPricePeso(String(Number(p.price_centavos) / 100));
    setSalePricePeso(p.sale_price_centavos ? String(Number(p.sale_price_centavos) / 100) : '');
    setStockQty(String(p.stock_qty ?? 0));
    setWarrantyInfo(String(p.warranty_info || ''));
    setStatus(String(p.status));
    setIsFeatured(Number(p.is_featured) === 1);
    const resolved = resolveBestImageForProduct(p);
    setImageUrl(resolved || '/src/assets/images/pc_chassis_airflow_1796350821547.jpg');
    setUploadingImage(false);
    setDescription(String(p.description || ''));
    setModalOpen(true);
  };

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/webp', 'image/gif'];
    const allowedExt = /\.(png|jpe?g|jfif|webp|gif)$/.test(lowerName);
    if (!allowedTypes.includes(file.type) && !allowedExt) {
      notify('Please select a PNG, JPG, WEBP, or GIF image file.', 'error');
      inputEl.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      notify('Selected image must be smaller than 10 MB.', 'error');
      inputEl.value = '';
      return;
    }
    setUploadingImage(true);
    try {
      const dataUrl = await prepareUploadImageDataUrl(file);
      let nextImageUrl = dataUrl;
      try {
        const payload = await apiFetch<{ imageUrl: string }>('/api/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({ dataUrl, filename: file.name }),
        });
        if (payload?.imageUrl) {
          nextImageUrl = payload.imageUrl;
        }
      } catch {
        // Keep compressed inline dataUrl so product photo uploads always work on Vercel
      }
      setImageUrl(nextImageUrl);
      notify('Product photo uploaded from your files.', 'success');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to upload product photo.', 'error');
    } finally {
      setUploadingImage(false);
      inputEl.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadingImage || savingProduct) return;
    if (categoryIds.length === 0) {
      notify('Please select at least one category.', 'error');
      setCatPickerOpen(true);
      return;
    }
    if (!Number(pricePeso) || Number(pricePeso) <= 0) {
      notify('Please enter a valid positive price in PHP.', 'error');
      return;
    }
    setSavingProduct(true);
    try {
      const cleanSku = sku.trim().toUpperCase();
      const normalizedStockQty = Math.max(0, Math.round(Number(stockQty) || 0));
      const effectiveStatus =
        normalizedStockQty === 0 && status === 'Active'
          ? 'Out of Stock'
          : normalizedStockQty > 0 && status === 'Out of Stock'
          ? 'Active'
          : status;
      const chosenBrandName = brands.find((b) => b.id === brandId)?.name || 'Davao Tech Bargain';
      const chosenCatNames =
        categories
          .filter((c) => categoryIds.includes(c.id))
          .map((c) => c.name)
          .join(', ') || 'Laptops';

      let savedId: number | string = editingId || editingCloudId || 0;
      let savedSlug = '';
      let savedImageUrl = imageUrl.trim();
      let savedInSql = false;
      let sqlErrorMsg = '';

      if (editingId) {
        try {
          const res = await apiFetch<{ id?: number; sku?: string; imageUrl?: string }>(
            `/api/admin/products/${editingId}`,
            {
              method: 'PUT',
              body: JSON.stringify({
                name,
                sku: cleanSku,
                brandId,
                categoryId: categoryIds[0],
                categoryIds,
                model,
                pricePeso: Number(pricePeso),
                salePricePeso: salePricePeso ? Number(salePricePeso) : null,
                stockQty: normalizedStockQty,
                warrantyInfo,
                status: effectiveStatus,
                isFeatured,
                imageUrl: savedImageUrl,
                description,
              }),
            }
          );
          savedId = res.id || editingId;
          savedImageUrl = res.imageUrl || savedImageUrl;
          const existingRow = products.find(
            (p) => Number(p.id) === Number(savedId) || String(p.sku || '').toUpperCase() === cleanSku
          );
          savedSlug = String(existingRow?.slug || `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${savedId}`);
          savedInSql = true;
        } catch (err: unknown) {
          sqlErrorMsg = err instanceof Error ? err.message : '';
          savedInSql = false;
        }
      }

      if (!savedInSql && (!editingId || !sqlErrorMsg.toLowerCase().includes('required'))) {
        try {
          const res = await apiFetch<{ id: number; sku?: string; slug?: string; imageUrl?: string }>(
            '/api/admin/products',
            {
              method: 'POST',
              body: JSON.stringify({
                name,
                sku: cleanSku,
                brandId,
                categoryId: categoryIds[0],
                categoryIds,
                model,
                pricePeso: Number(pricePeso),
                salePricePeso: salePricePeso ? Number(salePricePeso) : null,
                stockQty: normalizedStockQty,
                warrantyInfo,
                status: effectiveStatus,
                isFeatured,
                imageUrl: savedImageUrl,
                description,
              }),
            }
          );
          savedId = res.id;
          savedSlug = res.slug || `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${savedId}`;
          savedImageUrl = res.imageUrl || savedImageUrl;
          savedInSql = true;
        } catch (err: unknown) {
          if (!sqlErrorMsg && err instanceof Error) sqlErrorMsg = err.message;
          savedSlug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`;
          if (!savedId) savedId = cleanSku;
        }
      }

      clearCatalogDeletedTombstone(savedId, cleanSku);
      clearLocalStockOverride(cleanSku);
      setAdminStockOverride(cleanSku, normalizedStockQty, effectiveStatus);
      setAdminFeaturedOverride(cleanSku, isFeatured);
      markAdminProductDirty(cleanSku);

      const vaultRecord = {
        id: savedId,
        sku: cleanSku,
        name,
        slug: savedSlug,
        brand_id: brandId,
        brand_name: chosenBrandName,
        category_id: categoryIds[0],
        category_ids: categoryIds,
        category_name: chosenCatNames,
        model,
        description,
        warranty_info: warrantyInfo,
        price_centavos: Math.round(Number(pricePeso) * 100),
        sale_price_centavos: salePricePeso ? Math.round(Number(salePricePeso) * 100) : null,
        stock_qty: normalizedStockQty,
        status: effectiveStatus,
        is_featured: isFeatured ? 1 : 0,
        primary_image: savedImageUrl,
      };
      const vaultEntries = upsertAdminCatalogVault([vaultRecord]);

      setSqlProducts((prev) => {
        const nextRow = { ...vaultRecord, cloud_id: editingCloudId || undefined };
        const idx = prev.findIndex(
          (p) =>
            (Number(savedId) > 0 && Number(p.id) === Number(savedId)) ||
            String(p.sku || '').toUpperCase() === cleanSku
        );
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...nextRow };
          return copy;
        }
        return [nextRow, ...prev];
      });

      let syncedToCloud = false;
      let cloudSyncError = '';
      if (isBootstrapAdmin && vaultEntries[0]) {
        const cloudInput = editingCloudId
          ? { ...vaultEntries[0], productId: editingCloudId }
          : vaultEntries[0];
        try {
          syncedToCloud = await syncSingleProductToCloudCatalog(cloudInput);
          if (syncedToCloud) clearAdminProductDirty(cleanSku);
        } catch (cloudErr: unknown) {
          cloudSyncError = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
        }
      }

      if (!savedInSql && !syncedToCloud && isBootstrapAdmin) {
        throw new Error(cloudSyncError || sqlErrorMsg || 'Unable to save product to local or cloud database.');
      }

      setStockRevision((r) => r + 1);
      broadcastLiveSync(['products', 'inventory'], 'admin');
      if (syncedToCloud) {
        notify(
          editingId || editingCloudId
            ? 'Product updated & synced to all devices.'
            : 'Product created & synced to all devices.',
          'success'
        );
      } else if (isBootstrapAdmin) {
        notify(
          `Saved locally only — Cloud DB sync failed: ${cloudSyncError || 'Click Sync to All Devices to retry.'}`,
          'error'
        );
      } else {
        notify(
          `Saved on this device only (Stock: ${normalizedStockQty}). Other devices still show the old Cloud DB stock until you click "Connect Cloud DB & Sync".`,
          'info'
        );
      }

      setCatPickerOpen(false);
      setModalOpen(false);
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to save product.', 'error');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async (p: Record<string, unknown>) => {
    const pid = Number(p.id);
    const hasNumId = Number.isFinite(pid) && pid > 0;
    const keyId = hasNumId ? pid : String(p.cloud_id || p.id || p.sku || '');
    if (!keyId || deletingProductId === keyId) return;
    setDeletingProductId(keyId);
    try {
      let msg = 'Product deleted from catalog.';
      let deletedSku = String(p.sku || '');
      if (hasNumId) {
        try {
          const res = await apiFetch<{ message: string; sku?: string }>(`/api/admin/products/${pid}`, {
            method: 'DELETE',
          });
          msg = res.message || msg;
          deletedSku = String(res.sku || deletedSku);
        } catch {
          // continue to tombstone & cloud delete
        }
      }
      const deletedKeys = markCatalogDeletedInVault(keyId, deletedSku);
      if (p.cloud_id && !deletedKeys.includes(String(p.cloud_id))) {
        deletedKeys.push(String(p.cloud_id));
      }
      let cloudDeleted = false;
      let cloudErrText = '';
      if (isBootstrapAdmin && deletedKeys.length > 0) {
        try {
          await deleteProductsFromCloudCatalog(deletedKeys);
          clearPendingCatalogCloudDeletes(deletedKeys);
          cloudDeleted = true;
        } catch (cloudErr: unknown) {
          cloudErrText = cloudErr instanceof Error ? cloudErr.message : 'Cloud delete failed';
        }
      }
      broadcastLiveSync(['products', 'inventory'], 'admin');
      if (cloudDeleted) {
        notify(`${msg} Synced across all devices.`, 'info');
      } else if (isBootstrapAdmin) {
        notify(`${msg} (Cloud DB delete queued: ${cloudErrText || 'pending retry'})`, 'info');
      } else {
        notify('Deleted on this device only. Connect Cloud DB to remove from all devices.', 'info');
      }
      load();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete product.', 'error');
    } finally {
      setDeletingProductId(null);
    }
  };

  const handleToggleFeatured = async (p: Record<string, unknown>) => {
    const skuUpper = String(p.sku || '').trim().toUpperCase();
    if (!skuUpper || togglingFeaturedSku === skuUpper) return;
    const nextFeatured = Number(p.is_featured) !== 1;
    setTogglingFeaturedSku(skuUpper);

    try {
      setAdminFeaturedOverride(skuUpper, nextFeatured);
      markAdminProductDirty(skuUpper);
      const updatedRecord = {
        ...p,
        is_featured: nextFeatured ? 1 : 0,
      };
      const vaultEntries = upsertAdminCatalogVault([updatedRecord]);
      setSqlProducts((prev) =>
        prev.map((row) =>
          String(row.sku || '').trim().toUpperCase() === skuUpper
            ? { ...row, is_featured: nextFeatured ? 1 : 0 }
            : row
        )
      );

      const numId = Number(p.id);
      let savedInSql = false;
      try {
        await apiFetch(`/api/admin/products/${Number.isFinite(numId) && numId > 0 ? numId : 0}/featured`, {
          method: 'PATCH',
          body: JSON.stringify({ isFeatured: nextFeatured, sku: skuUpper }),
        });
        savedInSql = true;
      } catch {
        // serverless fallback handled via catalog vault & cloud sync
      }

      let syncedToCloud = false;
      let cloudErrText = '';
      if (isBootstrapAdmin && vaultEntries[0]) {
        const cloudInput = p.cloud_id
          ? { ...vaultEntries[0], productId: String(p.cloud_id) }
          : vaultEntries[0];
        try {
          syncedToCloud = await syncSingleProductToCloudCatalog(cloudInput);
          if (syncedToCloud) clearAdminProductDirty(skuUpper);
        } catch (cloudErr: unknown) {
          cloudErrText = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
        }
      }

      if (!savedInSql && !syncedToCloud && isBootstrapAdmin) {
        throw new Error(cloudErrText || 'Unable to save featured status.');
      }

      setStockRevision((r) => r + 1);
      broadcastLiveSync(['products'], 'admin');
      if (syncedToCloud) {
        notify(
          nextFeatured
            ? `${String(p.name)} is now Featured across all devices.`
            : `Removed ${String(p.name)} from Featured across all devices.`,
          'success'
        );
      } else if (isBootstrapAdmin) {
        notify(`Updated locally only — Cloud DB sync failed: ${cloudErrText || 'Click Sync to All Devices to retry.'}`, 'error');
      } else {
        notify('Updated on this device only. Click "Connect Cloud DB & Sync" to update other devices.', 'info');
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update featured status.', 'error');
    } finally {
      setTogglingFeaturedSku(null);
    }
  };

  const openCategoryManager = () => {
    const selectedCat = categories.find((c) => categoryIds.includes(c.id));
    setNewCatName('');
    setNewCatGroup(selectedCat?.parent_group || OFFICIAL_CATEGORY_GROUPS[0]);
    setEditingCatId(null);
    setCatModalOpen(true);
  };

  const syncLatestCategoriesIfBootstrap = async (): Promise<boolean> => {
    if (!isBootstrapAdmin) return false;
    const latest = await apiFetch<
      Array<{ id: number; parent_group: string; name: string; slug: string; product_count?: number }>
    >('/api/categories');
    if (Array.isArray(latest) && latest.length > 0) {
      const count = await syncCategoriesToCloud(latest);
      return count > 0;
    }
    return false;
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCatName.trim();
    if (!trimmed || savingCat) return;
    setSavingCat(true);
    try {
      const fallbackSlug = trimmed
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `cat-${Date.now()}`;
      const maxExistingId = categories.reduce((mx, c) => Math.max(mx, Number(c.id) || 0), 0);
      let created: { id: number; name: string; parent_group: string; slug?: string } = {
        id: maxExistingId + 1,
        name: trimmed,
        parent_group: newCatGroup,
        slug: fallbackSlug,
      };
      let savedInSql = false;
      try {
        created = await apiFetch<{ id: number; name: string; parent_group: string; slug?: string }>(
          '/api/admin/categories',
          {
            method: 'POST',
            body: JSON.stringify({ name: trimmed, parentGroup: newCatGroup }),
          }
        );
        savedInSql = true;
      } catch {
        // Vercel cold-start fallback: sync directly to Firestore storeCategories
      }
      let cloudSynced = false;
      let cloudErrMsg = '';
      if (isBootstrapAdmin) {
        try {
          if (savedInSql) {
            cloudSynced = await syncLatestCategoriesIfBootstrap();
          } else {
            const count = await syncCategoriesToCloud([
              {
                id: created.id,
                parent_group: created.parent_group,
                name: created.name,
                slug: created.slug || fallbackSlug,
              },
            ]);
            cloudSynced = count > 0;
          }
        } catch (cloudErr: unknown) {
          cloudErrMsg = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
        }
      }
      if (!savedInSql && !cloudSynced) {
        throw new Error(cloudErrMsg || 'Unable to add category. Connect Cloud DB above and try again.');
      }
      await refreshCategories();
      broadcastLiveSync(['products'], 'admin');
      if (modalOpen) {
        setCategoryIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      }
      setNewCatName('');
      if (cloudSynced) {
        notify(`Added category "${created.name}" & synced to all devices.`, 'success');
      } else if (isBootstrapAdmin) {
        notify(
          `Added category "${created.name}" locally, but Cloud DB sync failed: ${cloudErrMsg || 'Check connection.'}`,
          'error'
        );
      } else {
        notify(
          `Added category "${created.name}" on this device only. Connect Cloud DB above to sync across devices.`,
          'info'
        );
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to add category.', 'error');
    } finally {
      setSavingCat(false);
    }
  };

  const handleUpdateCategory = async (cid: number) => {
    const trimmed = editingCatName.trim();
    if (!trimmed || savingCat) return;
    setSavingCat(true);
    try {
      const existingCat = categories.find((c) => c.id === cid);
      const updatedSlug =
        trimmed
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || existingCat?.slug || `cat-${cid}`;
      let savedInSql = false;
      try {
        await apiFetch(`/api/admin/categories/${cid}`, {
          method: 'PUT',
          body: JSON.stringify({ name: trimmed, parentGroup: editingCatGroup }),
        });
        savedInSql = true;
      } catch {
        // Vercel cold-start fallback: sync updated category directly to Firestore
      }
      let cloudSynced = false;
      let cloudErrMsg = '';
      if (isBootstrapAdmin) {
        try {
          if (savedInSql) {
            cloudSynced = await syncLatestCategoriesIfBootstrap();
          } else {
            const count = await syncCategoriesToCloud([
              {
                id: cid,
                parent_group: editingCatGroup,
                name: trimmed,
                slug: updatedSlug,
                product_count: existingCat?.product_count ?? 0,
              },
            ]);
            cloudSynced = count > 0;
          }
        } catch (cloudErr: unknown) {
          cloudErrMsg = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
        }
      }
      if (!savedInSql && !cloudSynced) {
        throw new Error(cloudErrMsg || 'Unable to update category. Connect Cloud DB above and try again.');
      }
      await refreshCategories();
      broadcastLiveSync(['products'], 'admin');
      load();
      setEditingCatId(null);
      if (cloudSynced) {
        notify('Category updated & synced to all devices.', 'success');
      } else if (isBootstrapAdmin) {
        notify(
          `Category updated locally, but Cloud DB sync failed: ${cloudErrMsg || 'Check connection.'}`,
          'error'
        );
      } else {
        notify(
          'Category updated on this device only. Connect Cloud DB above to sync across devices.',
          'info'
        );
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to update category.', 'error');
    } finally {
      setSavingCat(false);
    }
  };

  const handleDeleteCategory = async (cid: number) => {
    if (deletingCatId) return;
    setDeletingCatId(cid);
    try {
      let msg = 'Category deleted.';
      let deletedInSql = false;
      try {
        const res = await apiFetch<{ message: string }>(`/api/admin/categories/${cid}`, {
          method: 'DELETE',
        });
        msg = res.message || msg;
        deletedInSql = true;
      } catch {
        // Vercel cold-start fallback: delete directly from Firestore
      }
      let cloudDeleted = false;
      let cloudErrMsg = '';
      if (isBootstrapAdmin) {
        try {
          await deleteCategoryFromCloud(cid);
          cloudDeleted = true;
        } catch (cloudErr: unknown) {
          cloudErrMsg = cloudErr instanceof Error ? cloudErr.message : 'Cloud delete failed';
        }
      }
      if (!deletedInSql && !cloudDeleted) {
        throw new Error(cloudErrMsg || 'Unable to delete category. Connect Cloud DB above and try again.');
      }
      await refreshCategories();
      broadcastLiveSync(['products'], 'admin');
      setCategoryIds((prev) => {
        const next = prev.filter((id) => id !== cid);
        if (next.length > 0) return next;
        const fallback = categories.find((c) => c.id !== cid);
        return fallback ? [fallback.id] : [];
      });
      if (cloudDeleted) {
        notify(`${msg} Synced to all devices.`, 'info');
      } else if (isBootstrapAdmin && cloudErrMsg) {
        notify(`${msg} (Cloud DB sync error: ${cloudErrMsg})`, 'error');
      } else if (!isBootstrapAdmin) {
        notify(`${msg} (This device only — connect Cloud DB above to sync.)`, 'info');
      } else {
        notify(msg, 'info');
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Unable to delete category.', 'error');
    } finally {
      setDeletingCatId(null);
    }
  };

  const selectedCategories = categories.filter((c) => categoryIds.includes(c.id));
  const extraCategories = categories.filter(
    (c) =>
      !OFFICIAL_CATEGORY_GROUPS.includes(
        c.parent_group as (typeof OFFICIAL_CATEGORY_GROUPS)[number]
      )
  );

  const syncMetaBySku = useMemo(() => {
    const dirtyMap = getAdminProductDirtyMap();
    const adminStockMap = getAdminStockOverrides();
    const adminFeaturedMap = getAdminFeaturedOverrides();
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);
    const meta: Record<
      string,
      {
        unsynced: boolean;
        cloudStockQty: number | null;
        cloudStatus: string | null;
        cloudIsFeatured: boolean | null;
        product: Record<string, unknown>;
      }
    > = {};

    for (const p of products) {
      const skuUpper = String(p.sku || '').trim().toUpperCase();
      if (!skuUpper) continue;
      const cloudMatch = cloudBySku.get(skuUpper);
      const cloudTs = cloudMatch?.updatedAtMs || 0;
      const localStock = Number(p.stock_qty ?? 0);
      const localFeatured = Number(p.is_featured) === 1;
      const hasDirty = Boolean(skuUpper in dirtyMap && (!cloudTs || dirtyMap[skuUpper] >= cloudTs));
      const ovr = adminStockMap[skuUpper];
      const fOvr = adminFeaturedMap[skuUpper];
      const hasUnsyncedStockOvr = Boolean(
        ovr && (!cloudTs || ovr.updatedAt >= cloudTs) && (!cloudMatch || ovr.stockQty !== cloudMatch.stockQty)
      );
      const hasUnsyncedFeatOvr = Boolean(
        fOvr && (!cloudTs || fOvr.updatedAt >= cloudTs) && (!cloudMatch || fOvr.isFeatured !== cloudMatch.isFeatured)
      );
      const missingFromCloud = Boolean(cloudCatalogLoaded && !cloudMatch);
      const stockDiffersFromCloud = Boolean(cloudMatch && localStock !== cloudMatch.stockQty && (hasDirty || Boolean(ovr)));
      const featDiffersFromCloud = Boolean(cloudMatch && localFeatured !== cloudMatch.isFeatured && (hasDirty || Boolean(fOvr)));
      const unsynced =
        hasDirty || hasUnsyncedStockOvr || hasUnsyncedFeatOvr || missingFromCloud || stockDiffersFromCloud || featDiffersFromCloud;

      meta[skuUpper] = {
        unsynced,
        cloudStockQty: cloudMatch ? cloudMatch.stockQty : null,
        cloudStatus: cloudMatch ? cloudMatch.status : null,
        cloudIsFeatured: cloudMatch ? cloudMatch.isFeatured : null,
        product: p,
      };
    }
    return meta;
  }, [products, cloudCatalog, cloudCatalogLoaded, stockRevision]);

  const unsyncedProducts = useMemo(
    () => Object.entries(syncMetaBySku).filter(([, m]) => m.unsynced),
    [syncMetaBySku]
  );

  const handleSyncPendingProducts = async () => {
    if (syncingPending || unsyncedProducts.length === 0) return;
    if (!isBootstrapAdmin) {
      if (onConnectCloudDb) await onConnectCloudDb();
      return;
    }
    setSyncingPending(true);
    try {
      const vaultEntries = upsertAdminCatalogVault(
        unsyncedProducts.map(([, m]) => m.product)
      );
      if (vaultEntries.length === 0) {
        notify('No pending product records to sync.', 'info');
        return;
      }
      const cloudBySku = pickLatestCloudBySku(cloudCatalog);
      const payload = vaultEntries.map((entry) => {
        const cm = cloudBySku.get(entry.sku.toUpperCase());
        return cm ? { ...entry, productId: cm.productId } : entry;
      });
      const count = await syncProductsToCloudCatalog(payload);
      setStockRevision((r) => r + 1);
      broadcastLiveSync(['products', 'inventory'], 'admin');
      notify(
        `Synced ${count} ${count === 1 ? 'product' : 'products'} to Cloud DB across all devices.`,
        'success'
      );
    } catch (err: unknown) {
      notify(
        `Cloud DB sync failed: ${err instanceof Error ? err.message : 'Please retry.'}`,
        'error'
      );
    } finally {
      setSyncingPending(false);
    }
  };

  const featuredCount = products.filter((p) => Number(p.is_featured) === 1).length;
  const standardCount = products.length - featuredCount;

  const filtered = products.filter((p) => {
    const matchesSearch =
      String(p.name).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(p.sku).toLowerCase().includes(searchFilter.toLowerCase());
    if (!matchesSearch) return false;
    if (featuredFilter === 'featured') return Number(p.is_featured) === 1;
    if (featuredFilter === 'standard') return Number(p.is_featured) !== 1;
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold text-white">Product Catalog Management</h2>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openCategoryManager}
            className="px-3.5 py-2 rounded-lg border border-white/15 text-slate-200 hover:bg-white/5 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Pencil className="w-2.5 h-2.5 text-[#0088FF]" />
            Edit Categories
          </button>
          <button
            onClick={openCreate}
            className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] inline-flex items-center gap-1.5"
          >
            <Plus className="w-2.5 h-2.5" />
            Add Product
          </button>
        </div>
      </div>

      {/* Shipping Fee Configuration (Moved from Orders & Settings into Products UI) */}
      <form
        onSubmit={handleSaveShippingRates}
        className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">Shipping Fee Settings</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {shippingMode === 'free'
                ? 'Customer checkout totals equal exact product subtotal directly with ₱0.00 shipping fee.'
                : shippingMode === 'distance'
                ? 'Auto-computes courier fee based on buyer distance from Davao City Hub.'
                : 'Charges a fixed flat shipping fee for all Door-to-Door Delivery orders.'}
            </p>
          </div>
          <button
            type="submit"
            disabled={savingShippingFee}
            className="px-4 py-2 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            {savingShippingFee ? 'Saving...' : 'Save Shipping Fee'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Shipping Fee Calculation Mode</label>
            <select
              value={shippingMode}
              onChange={(e) => {
                const next =
                  e.target.value === 'flat'
                    ? 'flat'
                    : e.target.value === 'distance'
                    ? 'distance'
                    : 'free';
                setShippingMode(next);
                if (next === 'distance' && Number(baseShippingFeePeso) === 0) {
                  setBaseShippingFeePeso('300');
                }
                if (next === 'flat' && Number(shippingFeePeso) === 0) {
                  setShippingFeePeso('150');
                }
              }}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="free">No Shipping Fee (Direct Total — ₱0.00)</option>
              <option value="distance">Automatic Distance-Based (Shopee/TikTok Style from Davao City)</option>
              <option value="flat">Fixed Flat Rate Nationwide</option>
            </select>
          </div>

          {shippingMode === 'free' ? (
            <div className="md:col-span-2 bg-[#07090E] border border-emerald-500/25 rounded-lg p-3.5 text-xs text-slate-300 flex items-center">
              <div>
                <p className="font-semibold text-emerald-400">Direct Total Enabled (₱0.00 Shipping Fee)</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  No shipping fee is added on customer Cart, Checkout, or Orders dashboard.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-slate-400 mb-1">
                  {shippingMode === 'distance' ? 'Local Davao Base Fee (₱ PHP)' : 'Flat Delivery Fee (₱ PHP)'}
                </label>
                {shippingMode === 'distance' ? (
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={baseShippingFeePeso}
                    onChange={(e) => setBaseShippingFeePeso(e.target.value)}
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                  />
                ) : (
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={shippingFeePeso}
                    onChange={(e) => setShippingFeePeso(e.target.value)}
                    className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                  />
                )}
                <p className="text-[11px] text-slate-500 mt-1">
                  {shippingMode === 'distance'
                    ? 'Starting local rate in Davao City; scales automatically for Region, Mindanao, Visayas & Luzon.'
                    : 'Applied to all Door-to-Door Delivery orders (Store Pick Up is always ₱0.00).'}
                </p>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Free Shipping Min. Order (₱ PHP)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={freeThresholdPeso}
                  onChange={(e) => setFreeThresholdPeso(e.target.value)}
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono tabular-nums"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Orders at or above this amount get free delivery.
                </p>
              </div>
            </>
          )}
        </div>

        {shippingMode === 'distance' && (
          <div className="bg-[#07090E] border border-white/10 rounded-lg p-3 space-y-1.5 text-[11px] text-slate-300">
            <p className="font-semibold text-white">
              Auto Distance Tiers Preview (Base ₱{Number(baseShippingFeePeso) || 45})
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1 font-mono text-slate-400">
              <div className="flex justify-between gap-2">
                <span>Davao City (~5–25 km):</span>
                <span className="text-white">₱{(Number(baseShippingFeePeso) || 45) + 5} – ₱{(Number(baseShippingFeePeso) || 45) + 35}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Davao Region (~30–160 km):</span>
                <span className="text-white">₱{(Number(baseShippingFeePeso) || 45) + 40} – ₱{(Number(baseShippingFeePeso) || 45) + 100}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Mindanao (~170–520 km):</span>
                <span className="text-white">₱{(Number(baseShippingFeePeso) || 45) + 80} – ₱{(Number(baseShippingFeePeso) || 45) + 140}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Visayas (Air/Sea):</span>
                <span className="text-white">₱{(Number(baseShippingFeePeso) || 45) + 140} – ₱{(Number(baseShippingFeePeso) || 45) + 155}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Metro Manila & Luzon:</span>
                <span className="text-white">₱{(Number(baseShippingFeePeso) || 45) + 195} – ₱{(Number(baseShippingFeePeso) || 45) + 225}</span>
              </div>
            </div>
          </div>
        )}
      </form>

      {/* Featured Filter & Sync Summary Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0F131C] border border-white/10 rounded-xl px-4 py-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#07090E] border border-white/10 rounded-lg">
          <button
            type="button"
            onClick={() => setFeaturedFilter('all')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              featuredFilter === 'all'
                ? 'bg-[#0088FF] text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            All Products ({products.length})
          </button>
          <button
            type="button"
            onClick={() => setFeaturedFilter('featured')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 tabular-nums ${
              featuredFilter === 'featured'
                ? 'bg-[#0088FF] text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Star className="w-3 h-3 shrink-0" />
            <span>Featured ({featuredCount})</span>
          </button>
          <button
            type="button"
            onClick={() => setFeaturedFilter('standard')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              featuredFilter === 'standard'
                ? 'bg-[#0088FF] text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Standard ({standardCount})
          </button>
        </div>
        <p className="text-xs text-slate-400 tabular-nums">
          <span className="text-slate-200 font-medium">{featuredCount}</span> featured{' '}
          {featuredCount === 1 ? 'product' : 'products'} prioritized first on Customer Catalog
        </p>
      </div>

      {unsyncedProducts.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold text-amber-100">
                {unsyncedProducts.length}{' '}
                {unsyncedProducts.length === 1 ? 'product is' : 'products are'} saved on this device only (not yet synced to other devices)
              </p>
              <p className="text-[11px] text-amber-200/90 break-words">
                {unsyncedProducts
                  .slice(0, 3)
                  .map(([skuKey, m]) =>
                    m.cloudStockQty !== null
                      ? `${skuKey}: Local Stock ${String(m.product.stock_qty ?? 0)} vs Cloud DB ${m.cloudStockQty}`
                      : `${skuKey}: Not yet in Cloud DB`
                  )
                  .join(' · ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={syncingPending || connectingCloudDb}
            onClick={() => void handleSyncPendingProducts()}
            className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#07090E] text-xs font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingPending ? 'animate-spin' : ''}`} />
            <span>
              {isBootstrapAdmin
                ? syncingPending
                  ? 'Syncing...'
                  : `Sync to All Devices (${unsyncedProducts.length})`
                : connectingCloudDb
                ? 'Connecting...'
                : 'Connect Cloud DB & Sync'}
            </span>
          </button>
        </div>
      )}

      {/* Mobile, Tablet & Compact Laptop Stacked Product Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {filtered.length === 0 ? (
          <div className="md:col-span-2 bg-[#0F131C] border border-white/10 rounded-xl p-6 text-center text-xs text-slate-400">
            {products.length === 0
              ? 'No products yet. Tap Add Product to create your first listing.'
              : featuredFilter === 'featured'
              ? 'No featured products yet. Click Set Featured on any product to highlight it.'
              : 'No products match your filter.'}
          </div>
        ) : (
          filtered.map((p, idx) => {
            const skuUpper = String(p.sku || '').trim().toUpperCase();
            const isProdFeatured = Number(p.is_featured) === 1;
            const isTogglingFeatured = togglingFeaturedSku === skuUpper;
            const rowKey = String(p.cloud_id || p.sku || p.id || idx);
            const itemDeleteKey =
              Number.isFinite(Number(p.id)) && Number(p.id) > 0
                ? Number(p.id)
                : String(p.cloud_id || p.id || p.sku || '');
            const syncMeta = syncMetaBySku[skuUpper];
            const isUnsynced = Boolean(syncMeta?.unsynced);
            return (
              <div
                key={rowKey}
                className={`bg-[#0F131C] rounded-xl p-4 space-y-3 text-xs flex flex-col justify-between ${
                  isUnsynced ? 'border border-amber-500/50' : 'border border-white/10'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-14 h-11 rounded-md overflow-hidden bg-[#07090E] border border-white/10 shrink-0">
                    <ProductImage
                      key={`${rowKey}-${String(p.primary_image || '')}`}
                      src={String(p.primary_image || '')}
                      alt={String(p.name)}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[11px] text-slate-400">{String(p.sku)}</p>
                    <p className="font-semibold text-white line-clamp-2 leading-snug">
                      {String(p.name)}
                    </p>
                    <p className="text-[11px] text-slate-400 line-clamp-2">{String(p.category_name)}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono font-bold text-white tabular-nums">
                      {formatPHP(Number(p.sale_price_centavos ?? p.price_centavos))}
                    </p>
                    <p className={`text-[11px] tabular-nums ${isUnsynced ? 'text-amber-300 font-semibold' : 'text-slate-300'}`}>
                      Stock: {String(p.stock_qty ?? 0)}
                    </p>
                  </div>
                </div>
                {isUnsynced && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <CloudOff className="w-3 h-3 text-amber-400 shrink-0" />
                      {syncMeta?.cloudStockQty !== null
                        ? `Local only · Other devices see: ${syncMeta.cloudStockQty}`
                        : 'Local only · Not synced to Cloud DB'}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
                  <span className="text-[11px] text-slate-300">Status: {String(p.status)}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isTogglingFeatured}
                      onClick={() => void handleToggleFeatured(p)}
                      className={`px-2.5 py-1.5 rounded border font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                        isProdFeatured
                          ? 'border-[#0088FF]/50 bg-[#0088FF]/15 text-[#66B8FF] hover:bg-[#0088FF]/25'
                          : 'border-white/15 text-slate-300 hover:text-white hover:bg-white/5'
                      }`}
                    >
                      <Star className={`w-3 h-3 shrink-0 ${isProdFeatured ? 'fill-[#0088FF] text-[#0088FF]' : ''}`} />
                      <span>{isTogglingFeatured ? 'Saving...' : isProdFeatured ? 'Featured' : 'Set Featured'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(p)}
                      className="px-3 py-1.5 rounded border border-[#0088FF]/45 text-[#0088FF] hover:bg-[#0088FF]/10 font-medium whitespace-nowrap"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={deletingProductId === itemDeleteKey}
                      onClick={() => void handleDeleteProduct(p)}
                      className="px-3 py-1.5 rounded border border-red-500/40 text-red-400 hover:bg-red-500/10 font-medium disabled:opacity-50 whitespace-nowrap"
                    >
                      {deletingProductId === itemDeleteKey ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Photo</th>
              <th className="py-3 px-4">SKU</th>
              <th className="py-3 px-4">Product Name</th>
              <th className="py-3 px-4">Category</th>
              <th className="py-3 px-4 text-right">Price</th>
              <th className="py-3 px-4 text-right">Stock</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Featured</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 px-4 text-center text-slate-400">
                  {products.length === 0
                    ? 'No products yet. Click Add Product to create your first listing.'
                    : featuredFilter === 'featured'
                    ? 'No featured products yet. Click Set Featured on any row to feature it.'
                    : 'No products match your filter.'}
                </td>
              </tr>
            ) : (
              filtered.map((p, idx) => {
                const skuUpper = String(p.sku || '').trim().toUpperCase();
                const isProdFeatured = Number(p.is_featured) === 1;
                const isTogglingFeatured = togglingFeaturedSku === skuUpper;
                const rowKey = String(p.cloud_id || p.sku || p.id || idx);
                const itemDeleteKey =
                  Number.isFinite(Number(p.id)) && Number(p.id) > 0
                    ? Number(p.id)
                    : String(p.cloud_id || p.id || p.sku || '');
                const syncMeta = syncMetaBySku[skuUpper];
                const isUnsynced = Boolean(syncMeta?.unsynced);
                return (
                  <tr key={rowKey} className={isUnsynced ? 'bg-amber-500/[0.04] hover:bg-amber-500/[0.07]' : 'hover:bg-white/[0.02]'}>
                    <td className="py-2.5 px-4">
                      <div className="w-12 h-9 rounded-md overflow-hidden bg-[#07090E] border border-white/10">
                        <ProductImage
                          key={`${rowKey}-${String(p.primary_image || '')}`}
                          src={String(p.primary_image || '')}
                          alt={String(p.name)}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">{String(p.sku)}</td>
                    <td className="py-3 px-4 font-medium text-white">
                      <div>{String(p.name)}</div>
                      {isUnsynced && (
                        <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-200">
                          <CloudOff className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                          <span>
                            {syncMeta?.cloudStockQty !== null
                              ? `Local only · Cloud DB: ${syncMeta.cloudStockQty}`
                              : 'Local only · Not synced'}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-400 max-w-[220px]">{String(p.category_name)}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-white">
                      {formatPHP(Number(p.sale_price_centavos ?? p.price_centavos))}
                    </td>
                    <td className={`py-3 px-4 text-right font-mono tabular-nums ${isUnsynced ? 'text-amber-300 font-bold' : 'text-slate-200'}`}>
                      {String(p.stock_qty ?? 0)}
                    </td>
                    <td className="py-3 px-4 text-slate-200 whitespace-nowrap">{String(p.status)}</td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        disabled={isTogglingFeatured}
                        onClick={() => void handleToggleFeatured(p)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                          isProdFeatured
                            ? 'border-[#0088FF]/50 bg-[#0088FF]/15 text-[#66B8FF] hover:bg-[#0088FF]/25'
                            : 'border-white/15 text-slate-300 hover:text-white hover:bg-white/5'
                        }`}
                      >
                        <Star className={`w-3 h-3 shrink-0 ${isProdFeatured ? 'fill-[#0088FF] text-[#0088FF]' : ''}`} />
                        <span>{isTogglingFeatured ? 'Saving...' : isProdFeatured ? 'Featured' : 'Set Featured'}</span>
                      </button>
                    </td>
                    <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                      <button onClick={() => openEdit(p)} className="text-[#0088FF] hover:underline">
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={deletingProductId === itemDeleteKey}
                        onClick={() => void handleDeleteProduct(p)}
                        className="text-red-400 hover:underline disabled:opacity-50"
                      >
                        {deletingProductId === itemDeleteKey ? 'Deleting...' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
          <form
            onSubmit={handleSave}
            className="w-full max-w-3xl bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-5 space-y-2.5 max-h-[92dvh] overflow-y-auto overflow-x-hidden"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base font-bold text-white">
                {editingId || editingCloudId ? 'Edit Product' : 'Add New Product'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setCatPickerOpen(false);
                  setModalOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
                aria-label="Close product modal"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-0.5">Product Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Product Name"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">SKU</label>
                <input
                  type="text"
                  required
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder="e.g. DTB-GPU-5080"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white uppercase font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Brand</label>
                <select
                  value={brandId}
                  onChange={(e) => setBrandId(Number(e.target.value))}
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="relative">
                <label className="block text-[11px] text-slate-400 mb-0.5">
                  Categories (Multi-Select Only)
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCatPickerOpen((prev) => !prev)}
                    className={`flex-1 min-w-0 flex items-center justify-between gap-2 bg-[#07090E] border rounded-lg px-2.5 py-1.5 text-xs text-left transition-colors ${
                      catPickerOpen
                        ? 'border-[#0088FF] text-white'
                        : 'border-white/15 text-white hover:border-white/30'
                    }`}
                  >
                    <span className="truncate">
                      {selectedCategories.length === 0
                        ? 'Select categories...'
                        : selectedCategories.length === 1
                        ? selectedCategories[0].name
                        : `${selectedCategories.length} selected: ${selectedCategories
                            .map((c) => c.name)
                            .join(', ')}`}
                    </span>
                    <ChevronDown
                      className={`w-3 h-3 shrink-0 text-slate-400 transition-transform ${
                        catPickerOpen ? 'rotate-180 text-[#0088FF]' : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCatPickerOpen(false);
                      openCategoryManager();
                    }}
                    title="Edit or add store categories"
                    className="shrink-0 px-2.5 py-1.5 rounded-lg border border-white/15 bg-[#07090E] text-slate-200 hover:border-[#0088FF]/60 hover:text-white text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Pencil className="w-2.5 h-2.5 text-[#0088FF]" />
                    Edit
                  </button>
                </div>

                {selectedCategories.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {selectedCategories.map((cat) => (
                      <span
                        key={cat.id}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0088FF]/15 border border-[#0088FF]/35 text-[10px] font-medium text-[#7CC4FF]"
                      >
                        <span className="truncate max-w-[140px]">{cat.name}</span>
                        <button
                          type="button"
                          onClick={() => toggleCategoryId(cat.id)}
                          className="hover:text-white"
                          aria-label={`Remove ${cat.name}`}
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {catPickerOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setCatPickerOpen(false)}
                    />
                    <div className="absolute left-0 right-0 top-[54px] z-30 bg-[#0A0E17] border border-[#0088FF]/50 rounded-xl shadow-2xl overflow-hidden">
                      <div className="px-3 py-2 bg-[#07090E] border-b border-white/10 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-200">
                          Select Categories ({categoryIds.length} selected)
                        </span>
                        <button
                          type="button"
                          onClick={() => setCatPickerOpen(false)}
                          className="px-2 py-0.5 rounded bg-[#0088FF] text-white text-[10px] font-semibold hover:bg-[#0073DB]"
                        >
                          Done
                        </button>
                      </div>
                      <div className="max-h-56 overflow-y-auto p-2 space-y-2.5">
                        {OFFICIAL_CATEGORY_GROUPS.map((grp) => {
                          const items = categories.filter((c) => c.parent_group === grp);
                          if (items.length === 0) return null;
                          return (
                            <div key={grp} className="space-y-1">
                              <p className="px-1.5 text-[10px] font-semibold tracking-wider text-[#0088FF]">
                                {grp}
                              </p>
                              <div className="space-y-0.5">
                                {items.map((c) => {
                                  const checked = categoryIds.includes(c.id);
                                  return (
                                    <label
                                      key={c.id}
                                      className={`flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer text-xs transition-colors ${
                                        checked
                                          ? 'bg-[#0088FF]/15 text-white'
                                          : 'text-slate-300 hover:bg-white/5'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggleCategoryId(c.id)}
                                        className="rounded border-white/30 bg-[#07090E] text-[#0088FF] focus:ring-0"
                                      />
                                      <span className="flex-1 truncate">{c.name}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                        {extraCategories.length > 0 && (
                          <div className="space-y-1">
                            <p className="px-1.5 text-[10px] font-semibold tracking-wider text-slate-400">
                              OTHER CATEGORIES
                            </p>
                            <div className="space-y-0.5">
                              {extraCategories.map((c) => {
                                const checked = categoryIds.includes(c.id);
                                return (
                                  <label
                                    key={c.id}
                                    className={`flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer text-xs transition-colors ${
                                      checked
                                        ? 'bg-[#0088FF]/15 text-white'
                                        : 'text-slate-300 hover:bg-white/5'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleCategoryId(c.id)}
                                      className="rounded border-white/30 bg-[#07090E] text-[#0088FF] focus:ring-0"
                                    />
                                    <span className="flex-1 truncate">
                                      {c.name} ({c.parent_group})
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Price (PHP ₱)</label>
                <input
                  type="number"
                  required
                  value={pricePeso}
                  onChange={(e) => setPricePeso(e.target.value)}
                  placeholder="Price in PHP"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Sale Price (Opt.)</label>
                <input
                  type="number"
                  value={salePricePeso}
                  onChange={(e) => setSalePricePeso(e.target.value)}
                  placeholder="Sale Price"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Stock Qty</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={stockQty}
                  onChange={(e) => setStockQty(e.target.value)}
                  placeholder="Stock Qty"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                  <option value="Out of Stock">Out of Stock</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Warranty Details</label>
                <input
                  type="text"
                  value={warrantyInfo}
                  onChange={(e) => setWarrantyInfo(e.target.value)}
                  placeholder="Warranty Details"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-0.5">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Product Description"
                  className="w-full bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </div>
            </div>

            <div className="bg-[#07090E] border border-white/10 rounded-lg p-2.5">
              <div className="flex flex-col sm:flex-row gap-2.5 items-start sm:items-center">
                <div className="w-20 h-14 rounded-md overflow-hidden bg-[#0F131C] border border-white/10 shrink-0">
                  <ProductImage
                    key={imageUrl}
                    src={imageUrl}
                    alt={name || 'Product Preview'}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex-1 space-y-1.5 w-full min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="cursor-pointer px-2.5 py-1.5 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap">
                      <Upload className="w-2.5 h-2.5" />
                      {uploadingImage ? 'Uploading...' : 'Upload Photo'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        disabled={uploadingImage}
                        onChange={handlePhotoFileChange}
                        className="sr-only"
                      />
                    </label>
                    <select
                      value={
                        [
                          '/src/assets/images/gpu_flagship_card_1796350820485.jpg',
                          '/src/assets/images/cpu_processor_chip_1796350820748.jpg',
                          '/src/assets/images/motherboard_flagship_1796350821853.jpg',
                          '/src/assets/images/pc_chassis_airflow_1796350821547.jpg',
                          '/src/assets/images/gaming_peripheral_desk_1796350821776.jpg',
                          '/src/assets/images/hero_custom_workstation_1796350819942.jpg',
                        ].includes(imageUrl)
                          ? imageUrl
                          : ''
                      }
                      onChange={(e) => {
                        if (e.target.value) setImageUrl(e.target.value);
                      }}
                      className="flex-1 min-w-[160px] bg-[#0F131C] border border-white/15 rounded-lg px-2.5 py-1.5 text-[11px] text-white"
                    >
                      <option value="">
                        {imageUrl.startsWith('/uploads/') || imageUrl.startsWith('data:image/')
                          ? 'Using Uploaded Local Photo'
                          : 'Studio Preset (Optional)'}
                      </option>
                      <option value="/src/assets/images/gpu_flagship_card_1796350820485.jpg">Studio Image: Graphics Card</option>
                      <option value="/src/assets/images/cpu_processor_chip_1796350820748.jpg">Studio Image: CPU Processor</option>
                      <option value="/src/assets/images/motherboard_flagship_1796350821853.jpg">Studio Image: Motherboard</option>
                      <option value="/src/assets/images/pc_chassis_airflow_1796350821547.jpg">Studio Image: Airflow Chassis</option>
                      <option value="/src/assets/images/gaming_peripheral_desk_1796350821776.jpg">Studio Image: Peripherals</option>
                      <option value="/src/assets/images/hero_custom_workstation_1796350819942.jpg">Studio Image: Custom Workstation</option>
                    </select>
                  </div>
                  {imageUrl.startsWith('data:image/') ? (
                    <div className="flex items-center justify-between gap-2 bg-[#0F131C] border border-emerald-500/30 rounded-lg px-2.5 py-1 text-[11px] text-emerald-300">
                      <span className="truncate">Uploaded photo embedded & ready to save</span>
                      <button
                        type="button"
                        onClick={() => setImageUrl('')}
                        className="text-slate-400 hover:text-white shrink-0 underline"
                      >
                        Use URL instead
                      </button>
                    </div>
                  ) : (
                    <input
                      type="text"
                      value={imageUrl}
                      onChange={(e) => setImageUrl(e.target.value)}
                      placeholder="Image URL or /uploads/products/... path"
                      className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-2.5 py-1 text-[11px] text-slate-300 font-mono"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isFeatured}
                  onChange={(e) => setIsFeatured(e.target.checked)}
                />
                Featured Product (Shown First in Customer Catalog)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCatPickerOpen(false);
                    setModalOpen(false);
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-white/15 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploadingImage || savingProduct}
                  className="px-4 py-1.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {uploadingImage ? 'Uploading Photo...' : savingProduct ? 'Saving...' : 'Save Product'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {catModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80">
          <div className="w-full max-w-2xl bg-[#0F131C] border border-white/15 rounded-xl p-5 sm:p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-white">
                  Edit Store Categories
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Add or rename categories available in the Product Category dropdown.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCatModalOpen(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
                aria-label="Close categories manager"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>

            <form
              onSubmit={handleCreateCategory}
              className="bg-[#07090E] border border-white/10 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
            >
              <div className="sm:col-span-5">
                <label className="block text-[11px] text-slate-400 mb-1">Group</label>
                <select
                  value={newCatGroup}
                  onChange={(e) => setNewCatGroup(e.target.value)}
                  className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                >
                  {OFFICIAL_CATEGORY_GROUPS.map((grp) => (
                    <option key={grp} value={grp}>
                      {grp}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-5">
                <label className="block text-[11px] text-slate-400 mb-1">New Category Name</label>
                <input
                  type="text"
                  required
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="e.g. Gaming Ultrabooks"
                  className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={savingCat || !newCatName.trim()}
                  className="w-full px-3 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB] disabled:opacity-50 inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5" />
                  Add
                </button>
              </div>
            </form>

            <div className="space-y-4">
              {OFFICIAL_CATEGORY_GROUPS.map((grp) => {
                const items = categories.filter((c) => c.parent_group === grp);
                return (
                  <div key={grp} className="border border-white/10 rounded-lg overflow-hidden">
                    <div className="bg-[#07090E] px-3.5 py-2 border-b border-white/10 flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0088FF] tracking-wide">
                        {grp}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {items.length} {items.length === 1 ? 'category' : 'categories'}
                      </span>
                    </div>
                    <div className="divide-y divide-white/8">
                      {items.length === 0 ? (
                        <p className="px-3.5 py-3 text-xs text-slate-500">
                          No categories in this group yet.
                        </p>
                      ) : (
                        items.map((cat) => {
                          const isEditing = editingCatId === cat.id;
                          return (
                            <div
                              key={cat.id}
                              className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              {isEditing ? (
                                <div className="flex-1 flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    value={editingCatName}
                                    onChange={(e) => setEditingCatName(e.target.value)}
                                    className="flex-1 min-w-[140px] bg-[#07090E] border border-[#0088FF]/60 rounded-lg px-2.5 py-1.5 text-xs text-white"
                                  />
                                  <select
                                    value={editingCatGroup}
                                    onChange={(e) => setEditingCatGroup(e.target.value)}
                                    className="bg-[#07090E] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white"
                                  >
                                    {OFFICIAL_CATEGORY_GROUPS.map((g) => (
                                      <option key={g} value={g}>
                                        {g}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    disabled={savingCat || !editingCatName.trim()}
                                    onClick={() => handleUpdateCategory(cat.id)}
                                    className="px-2.5 py-1.5 rounded-lg bg-[#0088FF] text-white text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                                  >
                                    <Check className="w-2.5 h-2.5" />
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingCatId(null)}
                                    className="px-2.5 py-1.5 rounded-lg border border-white/15 text-slate-300 text-xs"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-medium text-white truncate">
                                      {cat.name}
                                    </span>
                                    <span className="text-[11px] text-slate-400 tabular-nums">
                                      ({cat.product_count} {cat.product_count === 1 ? 'product' : 'products'})
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {modalOpen && (
                                      <button
                                        type="button"
                                        onClick={() => toggleCategoryId(cat.id)}
                                        className={`px-2 py-1 rounded border text-[11px] font-medium ${
                                          categoryIds.includes(cat.id)
                                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                                            : 'border-[#0088FF]/40 text-[#0088FF] hover:bg-[#0088FF]/10'
                                        }`}
                                      >
                                        {categoryIds.includes(cat.id) ? 'Selected ✓' : 'Select'}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingCatId(cat.id);
                                        setEditingCatName(cat.name);
                                        setEditingCatGroup(cat.parent_group);
                                      }}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/10 text-[11px] font-medium text-slate-200 hover:text-white hover:border-white/25 whitespace-nowrap"
                                      title="Edit category"
                                    >
                                      <Pencil className="w-2.5 h-2.5 shrink-0" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={deletingCatId === cat.id || cat.product_count > 0}
                                      onClick={() => handleDeleteCategory(cat.id)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-500/25 text-[11px] font-medium text-red-300 hover:bg-red-500/10 disabled:opacity-35 disabled:cursor-not-allowed whitespace-nowrap"
                                      title={
                                        cat.product_count > 0
                                          ? 'In use by existing products'
                                          : 'Delete unused category'
                                      }
                                    >
                                      <Trash2 className="w-2.5 h-2.5 shrink-0" />
                                      <span>Delete</span>
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setCatModalOpen(false)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminInventoryModule({
  searchFilter,
  onConnectCloudDb,
  connectingCloudDb,
}: {
  searchFilter: string;
  onConnectCloudDb?: () => Promise<void>;
  connectingCloudDb?: boolean;
}) {
  const { notify, user } = useApp();
  const {
    isBootstrapAdmin,
    cloudCatalog,
    cloudCatalogLoaded,
    cloudInventoryLogs,
    adjustCatalogStockInCloud,
    syncProductsToCloudCatalog,
  } = useFirebase();
  const [sqlData, setSqlData] = useState<{
    stockList: Record<string, unknown>[];
    logs: Record<string, unknown>[];
  }>({ stockList: [], logs: [] });
  const [stockRevision, setStockRevision] = useState(0);
  const [syncingPending, setSyncingPending] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<Record<string, unknown> | null>(null);
  const [actionType, setActionType] = useState<'in' | 'out' | 'set'>('in');
  const [quantity, setQuantity] = useState('5');

  const load = () => {
    apiFetch<typeof sqlData>('/api/admin/inventory').then(setSqlData).catch(() => {});
  };

  useEffect(() => {
    load();
    const onStockUpdated = () => setStockRevision((r) => r + 1);
    window.addEventListener('dtb:stock-updated', onStockUpdated);
    return () => window.removeEventListener('dtb:stock-updated', onStockUpdated);
  }, []);

  useLiveSync(['inventory', 'products'], load);

  const data = useMemo(() => {
    const deletedMap = getCatalogDeletedMap();
    const dirtyMap = getAdminProductDirtyMap();
    const adminStockMap = getAdminStockOverrides();
    const cloudSyncedActive = cloudCatalogLoaded && cloudCatalog.length > 0;
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);
    const stockMap = new Map<string, Record<string, unknown>>();
    for (const s of sqlData.stockList) {
      const key = String(s.sku || s.id || '').trim().toUpperCase();
      if (!key) continue;
      const docKey = deriveProductDocId(String(s.id));
      const skuKey = `sku_${deriveProductDocId(key)}`;
      if ((docKey in deletedMap) || (skuKey in deletedMap)) continue;
      const cloudMatch = cloudBySku.get(key);
      const hasDirty = Boolean(
        (key in dirtyMap) &&
          (!cloudMatch?.updatedAtMs || dirtyMap[key] >= cloudMatch.updatedAtMs)
      );
      if (cloudSyncedActive && !cloudMatch && !hasDirty) continue;
      stockMap.set(key, s);
    }
    for (const c of cloudCatalog) {
      const docKey = deriveProductDocId(c.productId || c.id);
      const key = String(c.sku || c.productId || '').trim().toUpperCase();
      const skuKey = `sku_${deriveProductDocId(key)}`;
      if (!key || (docKey in deletedMap) || (skuKey in deletedMap)) continue;
      const existingSql = stockMap.get(key);
      const hasDirty = Boolean(
        (key in dirtyMap) &&
          (!c.updatedAtMs || dirtyMap[key] >= c.updatedAtMs)
      );
      if (existingSql) {
        if (hasDirty) {
          stockMap.set(key, { ...existingSql, cloud_id: c.productId });
          continue;
        }
        stockMap.set(key, {
          ...existingSql,
          cloud_id: c.productId,
          name: c.name || existingSql.name,
          category_id: c.categoryId || existingSql.category_id,
          category_name: c.categoryName || existingSql.category_name,
          brand_id: c.brandId || existingSql.brand_id,
          brand_name: c.brandName || existingSql.brand_name,
          price_centavos: c.priceCentavos > 0 ? c.priceCentavos : existingSql.price_centavos,
          sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
          stock_qty: c.stockQty,
          status: c.status,
          primary_image:
            c.primaryImageUrl && !c.primaryImageUrl.startsWith('/uploads/')
              ? c.primaryImageUrl
              : existingSql.primary_image,
        });
        continue;
      }
      const numericId = Number(c.productId);
      stockMap.set(key, {
        id: Number.isFinite(numericId) && numericId > 0 ? numericId : c.productId,
        cloud_id: c.productId,
        sku: c.sku,
        name: c.name,
        category_id: c.categoryId || 1,
        category_name: c.categoryName || 'Hardware',
        brand_id: c.brandId || 1,
        brand_name: c.brandName || 'Davao Tech Bargain',
        price_centavos: c.priceCentavos,
        sale_price_centavos: c.salePriceCentavos > 0 ? c.salePriceCentavos : null,
        stock_qty: c.stockQty,
        low_stock_threshold: 5,
        status: c.status,
        primary_image: c.primaryImageUrl,
      });
    }

    const cloudUpdatedBySku = new Map(
      Array.from(cloudBySku.entries()).map(([k, v]) => [k, v.updatedAtMs || 0])
    );
    for (const [skuKey, entry] of stockMap.entries()) {
      const ovr = adminStockMap[skuKey];
      const cloudTs = cloudUpdatedBySku.get(skuKey) || 0;
      if (!ovr || (cloudTs > 0 && ovr.updatedAt < cloudTs)) continue;
      const curStatus = String(entry.status || 'Active');
      stockMap.set(skuKey, {
        ...entry,
        stock_qty: ovr.stockQty,
        status:
          curStatus === 'Inactive'
            ? 'Inactive'
            : ovr.stockQty <= 0
            ? 'Out of Stock'
            : 'Active',
      });
    }

    const logMap = new Map<string, Record<string, unknown>>();
    for (const l of sqlData.logs) {
      const key = `${String(l.sku || '')}::${String(l.created_at || '')}::${String(l.new_stock || '')}`;
      logMap.set(key, l);
    }
    for (const cl of cloudInventoryLogs as CloudInventoryLogRecord[]) {
      const key = `${cl.sku}::${cl.createdAtIso}::${cl.newStock}`;
      if (logMap.has(key)) continue;
      logMap.set(key, {
        id: cl.logId,
        sku: cl.sku,
        product_name: cl.productName,
        previous_stock: cl.previousStock,
        quantity_changed: cl.quantityChange,
        new_stock: cl.newStock,
        staff_name: cl.actorName || cl.actorEmail || 'Cloud Operator',
        created_at: cl.createdAtIso,
      });
    }

    return {
      stockList: Array.from(stockMap.values()),
      logs: Array.from(logMap.values()).sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || ''))
      ),
    };
  }, [sqlData, cloudCatalog, cloudCatalogLoaded, cloudInventoryLogs, stockRevision]);

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    const adjustedId = Number(adjustTarget.id);
    const sku = String(adjustTarget.sku || '').trim().toUpperCase();
    const qtyVal = Math.max(0, Math.round(Number(quantity) || 0));
    const prevStock = Number(adjustTarget.stock_qty ?? 0);
    const nextStock =
      actionType === 'in'
        ? prevStock + qtyVal
        : actionType === 'out'
        ? Math.max(0, prevStock - qtyVal)
        : qtyVal;
    const delta = nextStock - prevStock;
    const nextStatus =
      String(adjustTarget.status || 'Active') === 'Inactive'
        ? 'Inactive'
        : nextStock <= 0
        ? 'Out of Stock'
        : 'Active';
    const changeType: 'Restock' | 'Sale' | 'Adjustment' =
      actionType === 'in' ? 'Restock' : actionType === 'out' ? 'Sale' : 'Adjustment';

    let sqlOk = false;
    try {
      if ((Number.isFinite(adjustedId) && adjustedId > 0) || sku) {
        await apiFetch('/api/admin/inventory/adjust', {
          method: 'POST',
          body: JSON.stringify({
            productId: Number.isFinite(adjustedId) && adjustedId > 0 ? adjustedId : 0,
            sku,
            actionType,
            quantity: qtyVal,
            fallbackProduct: adjustTarget,
          }),
        });
        sqlOk = true;
      }
    } catch {
      sqlOk = false;
    }

    if (sku) {
      clearLocalStockOverride(sku);
      setAdminStockOverride(sku, nextStock, nextStatus);
      markAdminProductDirty(sku);
      upsertAdminCatalogVault([
        {
          ...adjustTarget,
          id: adjustTarget.id as number | string | undefined,
          sku,
          name: String(adjustTarget.name || 'Product'),
          stock_qty: nextStock,
          status: nextStatus,
        },
      ]);
    }

    const cloudMatch = cloudCatalog.find(
      (c) =>
        c.sku.toUpperCase() === sku ||
        c.productId === String(adjustTarget.cloud_id || adjustedId)
    );
    let cloudOk = false;
    let cloudErrText = '';
    if (isBootstrapAdmin) {
      try {
        cloudOk = await adjustCatalogStockInCloud({
          productId: String(adjustTarget.cloud_id || adjustedId || sku),
          productName: String(adjustTarget.name || cloudMatch?.name || 'Product'),
          sku: String(sku || cloudMatch?.sku || ''),
          changeType,
          quantityChange: delta,
          previousStock: prevStock,
          newStock: nextStock,
          reason: `Admin inventory ${actionType}: ${prevStock} -> ${nextStock}`,
          actorName: user?.fullName || 'Admin',
          actorEmail: user?.email || '',
          fallbackProduct: cloudMatch ? ({ ...cloudMatch } as Record<string, unknown>) : adjustTarget,
        });
        if (cloudOk && sku) clearAdminProductDirty(sku);
      } catch (cloudErr: unknown) {
        cloudErrText = cloudErr instanceof Error ? cloudErr.message : 'Cloud sync failed';
      }
    }

    if (sqlOk || cloudOk || sku) {
      setSqlData((prev) => ({
        ...prev,
        stockList: prev.stockList.map((row) =>
          String(row.sku || '').toUpperCase() === sku ||
          (Number(adjustedId) > 0 && Number(row.id) === adjustedId)
            ? { ...row, stock_qty: nextStock, status: nextStatus }
            : row
        ),
      }));
      setStockRevision((r) => r + 1);
      broadcastLiveSync(['inventory', 'products'], 'admin');
      if (cloudOk) {
        notify('Inventory updated & synced to all devices.', 'success');
      } else if (isBootstrapAdmin) {
        notify(`Stock updated locally only — Cloud DB sync failed: ${cloudErrText || 'Click Sync to All Devices to retry.'}`, 'error');
      } else {
        notify(`Stock saved on this device only (${nextStock}). Other devices still show the old Cloud DB stock until you connect & sync.`, 'info');
      }
      setAdjustTarget(null);
      load();
    } else {
      notify('Stock adjustment failed.', 'error');
    }
  };

  const filtered = data.stockList.filter(
    (s) =>
      String(s.name).toLowerCase().includes(searchFilter.toLowerCase()) ||
      String(s.sku).toLowerCase().includes(searchFilter.toLowerCase())
  );

  const invSyncMetaBySku = useMemo(() => {
    const dirtyMap = getAdminProductDirtyMap();
    const adminStockMap = getAdminStockOverrides();
    const cloudBySku = pickLatestCloudBySku(cloudCatalog);
    const meta: Record<string, { unsynced: boolean; cloudStockQty: number | null; item: Record<string, unknown> }> = {};
    for (const item of data.stockList) {
      const skuUpper = String(item.sku || '').trim().toUpperCase();
      if (!skuUpper) continue;
      const cm = cloudBySku.get(skuUpper);
      const cloudTs = cm?.updatedAtMs || 0;
      const hasDirty = Boolean(skuUpper in dirtyMap && (!cloudTs || dirtyMap[skuUpper] >= cloudTs));
      const ovr = adminStockMap[skuUpper];
      const hasUnsyncedStockOvr = Boolean(
        ovr && (!cloudTs || ovr.updatedAt >= cloudTs) && (!cm || ovr.stockQty !== cm.stockQty)
      );
      const missingFromCloud = Boolean(cloudCatalogLoaded && !cm);
      const differsFromCloud = Boolean(cm && Number(item.stock_qty ?? 0) !== cm.stockQty && (hasDirty || Boolean(ovr)));
      meta[skuUpper] = {
        unsynced: hasDirty || hasUnsyncedStockOvr || missingFromCloud || differsFromCloud,
        cloudStockQty: cm ? cm.stockQty : null,
        item,
      };
    }
    return meta;
  }, [data.stockList, cloudCatalog, cloudCatalogLoaded, stockRevision]);

  const unsyncedInvItems = useMemo(
    () => Object.entries(invSyncMetaBySku).filter(([, m]) => m.unsynced),
    [invSyncMetaBySku]
  );

  const handleSyncPendingInventory = async () => {
    if (syncingPending || unsyncedInvItems.length === 0) return;
    if (!isBootstrapAdmin) {
      if (onConnectCloudDb) await onConnectCloudDb();
      return;
    }
    setSyncingPending(true);
    try {
      const vaultEntries = upsertAdminCatalogVault(
        unsyncedInvItems.map(([, m]) => m.item)
      );
      const cloudBySku = pickLatestCloudBySku(cloudCatalog);
      const payload = vaultEntries.map((entry) => {
        const cm = cloudBySku.get(entry.sku.toUpperCase());
        return cm ? { ...entry, productId: cm.productId } : entry;
      });
      const count = await syncProductsToCloudCatalog(payload);
      setStockRevision((r) => r + 1);
      broadcastLiveSync(['inventory', 'products'], 'admin');
      notify(`Synced ${count} stock ${count === 1 ? 'record' : 'records'} to all devices.`, 'success');
    } catch (err: unknown) {
      notify(`Cloud DB sync failed: ${err instanceof Error ? err.message : 'Please retry.'}`, 'error');
    } finally {
      setSyncingPending(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold text-white">Inventory & Stock Control</h2>
      </div>

      {unsyncedInvItems.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-semibold text-amber-100">
                {unsyncedInvItems.length} stock {unsyncedInvItems.length === 1 ? 'update is' : 'updates are'} saved on this device only
              </p>
              <p className="text-[11px] text-amber-200/90 break-words">
                {unsyncedInvItems
                  .slice(0, 3)
                  .map(([skuKey, m]) =>
                    m.cloudStockQty !== null
                      ? `${skuKey}: Local ${String(m.item.stock_qty ?? 0)} vs Cloud DB ${m.cloudStockQty}`
                      : `${skuKey}: Not yet in Cloud DB`
                  )
                  .join(' · ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={syncingPending || connectingCloudDb}
            onClick={() => void handleSyncPendingInventory()}
            className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#07090E] text-xs font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingPending ? 'animate-spin' : ''}`} />
            <span>
              {isBootstrapAdmin
                ? syncingPending
                  ? 'Syncing...'
                  : `Sync to All Devices (${unsyncedInvItems.length})`
                : connectingCloudDb
                ? 'Connecting...'
                : 'Connect Cloud DB & Sync'}
            </span>
          </button>
        </div>
      )}

      {/* Mobile, Tablet & Compact Laptop Stacked Inventory Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {filtered.length === 0 ? (
          <div className="md:col-span-2 bg-[#0F131C] border border-white/10 rounded-xl p-6 text-center text-xs text-slate-400">
            No inventory records yet.
          </div>
        ) : (
          filtered.map((item, idx) => {
            const low = Number(item.stock_qty) <= Number(item.low_stock_threshold);
            const skuUpper = String(item.sku || '').trim().toUpperCase();
            const syncMeta = invSyncMetaBySku[skuUpper];
            const isUnsynced = Boolean(syncMeta?.unsynced);
            return (
              <div
                key={String(item.cloud_id || item.sku || item.id || idx)}
                className={`bg-[#0F131C] rounded-xl p-4 space-y-2.5 text-xs ${
                  isUnsynced ? 'border border-amber-500/50' : 'border border-white/10'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] text-slate-400">{String(item.sku)}</p>
                    <p className="text-white font-semibold truncate">{String(item.name)}</p>
                    <p className="text-[11px] text-slate-400">{String(item.category_name)}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={`font-mono font-bold tabular-nums ${isUnsynced || low ? 'text-amber-400' : 'text-white'}`}>
                      {String(item.stock_qty)} units
                    </p>
                    <p className="text-[11px] text-slate-400 tabular-nums">
                      Min: {String(item.low_stock_threshold)}
                    </p>
                  </div>
                </div>
                {isUnsynced && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 font-medium">
                    <CloudOff className="w-3 h-3 text-amber-400 shrink-0" />
                    <span>
                      {syncMeta?.cloudStockQty !== null
                        ? `Local only · Other devices see: ${syncMeta.cloudStockQty}`
                        : 'Local only · Not synced to Cloud DB'}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8">
                  <span className="text-[11px] text-slate-300">Status: {String(item.status)}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAdjustTarget(item);
                      setActionType('set');
                      setQuantity(String(item.stock_qty ?? 0));
                    }}
                    className="px-3 py-1.5 rounded border border-[#0088FF]/45 text-[#0088FF] hover:bg-[#0088FF]/10 font-medium"
                  >
                    Edit Stock
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">SKU</th>
              <th className="py-3 px-4">Product</th>
              <th className="py-3 px-4">Category</th>
              <th className="py-3 px-4 text-right">Current Stock</th>
              <th className="py-3 px-4 text-right">Threshold</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 px-4 text-center text-slate-400">
                  No inventory records yet.
                </td>
              </tr>
            ) : (
              filtered.map((item, idx) => {
                const low = Number(item.stock_qty) <= Number(item.low_stock_threshold);
                const skuUpper = String(item.sku || '').trim().toUpperCase();
                const syncMeta = invSyncMetaBySku[skuUpper];
                const isUnsynced = Boolean(syncMeta?.unsynced);
                return (
                  <tr key={String(item.cloud_id || item.sku || item.id || idx)} className={isUnsynced ? 'bg-amber-500/[0.04]' : undefined}>
                  <td className="py-3 px-4 font-mono text-slate-300">{String(item.sku)}</td>
                  <td className="py-3 px-4 text-white font-medium">
                    <div>{String(item.name)}</div>
                    {isUnsynced && (
                      <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10px] font-medium text-amber-200">
                        <CloudOff className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                        <span>
                          {syncMeta?.cloudStockQty !== null
                            ? `Local only · Cloud DB: ${syncMeta.cloudStockQty}`
                            : 'Local only · Not synced'}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-400">{String(item.category_name)}</td>
                  <td className={`py-3 px-4 text-right font-mono tabular-nums ${isUnsynced || low ? 'text-amber-400 font-bold' : 'text-white'}`}>
                    {String(item.stock_qty)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                    {String(item.low_stock_threshold)}
                  </td>
                  <td className="py-3 px-4 text-slate-300">{String(item.status)}</td>
                  <td className="py-3 px-4 text-right">
                    <button
                      onClick={() => {
                        setAdjustTarget(item);
                        setActionType('set');
                        setQuantity(String(item.stock_qty ?? 0));
                      }}
                      className="text-[#0088FF] hover:underline font-medium"
                    >
                      Edit Stock
                    </button>
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">Immutable Inventory Movement Logs</h3>
        <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {data.logs.slice(0, 15).map((l, idx) => (
            <div key={`${String(l.id || l.sku)}-${String(l.created_at || idx)}-${idx}`} className="bg-[#07090E] border border-white/8 rounded-lg p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-300 truncate">{String(l.sku)}</span>
                <span className="font-mono font-semibold text-[#0088FF] shrink-0">
                  {Number(l.quantity_changed) > 0 ? `+${String(l.quantity_changed)}` : String(l.quantity_changed)} (→ {String(l.new_stock)})
                </span>
              </div>
              <p className="text-white font-medium line-clamp-2">{String(l.product_name)}</p>
              <p className="text-[11px] text-slate-400">
                {String(l.staff_name || 'System')} · {new Date(String(l.created_at)).toLocaleString('en-PH')}
              </p>
            </div>
          ))}
        </div>
        <div className="hidden xl:block overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-slate-400">
              <tr>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">SKU</th>
                <th className="py-2 pr-3">Product</th>
                <th className="py-2 pr-3 text-right">Prev</th>
                <th className="py-2 pr-3 text-right">Change</th>
                <th className="py-2 pr-3 text-right">New</th>
                <th className="py-2 pr-3">Staff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {data.logs.slice(0, 25).map((l, idx) => (
                <tr key={`${String(l.id || l.sku)}-${String(l.created_at || idx)}-${idx}`}>
                  <td className="py-2 pr-3 font-mono text-slate-400">
                    {new Date(String(l.created_at)).toLocaleString('en-PH')}
                  </td>
                  <td className="py-2 pr-3 font-mono text-slate-300">{String(l.sku)}</td>
                  <td className="py-2 pr-3 text-white">{String(l.product_name)}</td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-400">
                    {String(l.previous_stock)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums text-[#0088FF]">
                    {Number(l.quantity_changed) > 0 ? `+${String(l.quantity_changed)}` : String(l.quantity_changed)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono tabular-nums text-white">
                    {String(l.new_stock)}
                  </td>
                  <td className="py-2 pr-3 text-slate-400">{String(l.staff_name || 'System')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {adjustTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75">
          <form
            onSubmit={handleAdjust}
            className="w-full max-w-md bg-[#0F131C] border border-white/15 rounded-xl p-4 sm:p-6 space-y-4 max-h-[92dvh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-bold text-white break-words">
                Adjust Stock: {String(adjustTarget.sku)}
              </h3>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                aria-label="Close stock adjustment"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Current Stock: {String(adjustTarget.stock_qty)} units
            </p>
            <select
              value={actionType}
              onChange={(e) => {
                const next = e.target.value as 'in' | 'out' | 'set';
                setActionType(next);
                setQuantity(next === 'set' ? String(adjustTarget.stock_qty ?? 0) : '1');
              }}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="set">Set Exact Count</option>
              <option value="in">Stock In (+ Add Units)</option>
              <option value="out">Stock Out (- Deduct Units)</option>
            </select>
            <input
              type="number"
              min={actionType === 'set' ? 0 : 1}
              required
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-sm text-white font-mono"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="px-4 py-2 rounded-lg border border-white/15 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold">
                Save Adjustment
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function AdminOrdersModule({
  searchFilter,
  onOpenTracking,
}: {
  searchFilter: string;
  onOpenTracking: (orderNumber?: string) => void;
}) {
  const { user, notify } = useApp();
  const {
    isBootstrapAdmin,
    cloudCatalog,
    cloudOrders,
    reconcileOrdersToCloud,
    updateCloudOrderTracking,
    adjustCatalogStockInCloud,
  } = useFirebase();
  const [sqlOrders, setSqlOrders] = useState<Record<string, unknown>[]>([]);
  const [staffMembers, setStaffMembers] = useState<Record<string, unknown>[]>([]);
  const [selectedOrderNumber, setSelectedOrderNumber] = useState<string | null>(null);
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [riderName, setRiderName] = useState('');
  const [riderPhone, setRiderPhone] = useState('');
  const [riderStatus, setRiderStatus] = useState<string>('Preparing Dispatch');
  const [modalPinMode, setModalPinMode] = useState<'rider' | 'customer'>('rider');
  const [geocodingModalCustomer, setGeocodingModalCustomer] = useState(false);
  const [savingModalTracking, setSavingModalTracking] = useState(false);

  const orders = useMemo(
    () => mergeAdminOrdersWithCloud(sqlOrders, cloudOrders),
    [sqlOrders, cloudOrders]
  );

  const selectedOrder = selectedOrderNumber
    ? orders.find((o) => String(o.order_number) === selectedOrderNumber) ?? null
    : null;

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/admin/orders')
      .then((res) => {
        setSqlOrders(res);
        void reconcileOrdersToCloud(res).catch(() => {});
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
    apiFetch<{ staffMembers?: Record<string, unknown>[] }>('/api/admin/staff')
      .then((res) => {
        if (Array.isArray(res.staffMembers)) {
          setStaffMembers(
            res.staffMembers.filter((m) => String(m.status || 'active') === 'active')
          );
        }
      })
      .catch(() => {});
  }, []);

  useLiveSync(['orders', 'payments'], load);

  const openOrderModal = (o: Record<string, unknown>) => {
    setSelectedOrderNumber(String(o.order_number));
    setCarrier(String(o.carrier || 'DTB Express Dispatch'));
    setTrackingNumber(String(o.tracking_number || ''));
    setRiderName(String(o.rider_name || ''));
    setRiderPhone(String(o.rider_phone || ''));
    setRiderStatus(String(o.rider_status || 'Preparing Dispatch'));
    setModalPinMode('rider');
  };

  const handleStatusChange = async (order: Record<string, unknown>, nextStatus: OrderStatus) => {
    const orderId = Number(order.id || 0);
    const orderNum = String(order.order_number || '');
    let sqlOk = false;
    let restoredItems: Array<{
      productId: number;
      sku: string;
      name: string;
      previousStock: number;
      newStock: number;
      quantityChanged: number;
    }> = [];
    try {
      const statusRes = await apiFetch<{
        restoredItems?: Array<{
          productId: number;
          sku: string;
          name: string;
          previousStock: number;
          newStock: number;
          quantityChanged: number;
        }>;
      }>(`/api/admin/orders/${orderId > 0 ? orderId : 0}/status`, {
        method: 'PUT',
        body: JSON.stringify({
          orderStatus: nextStatus,
          orderNumber: orderNum,
          fallbackOrder: order,
        }),
      });
      if (Array.isArray(statusRes?.restoredItems)) {
        restoredItems = statusRes.restoredItems;
      }
      sqlOk = true;
    } catch {
      sqlOk = false;
    }
    const cloudOk = await updateCloudOrderTracking(orderNum, {
      orderStatus: nextStatus,
      fallbackOrder: order,
    });
    if (isBootstrapAdmin && nextStatus === 'Cancelled' && restoredItems.length > 0) {
      for (const rItem of restoredItems) {
        const skuUpper = String(rItem.sku || '').trim().toUpperCase();
        const cloudMatch = cloudCatalog.find((c) => c.sku.trim().toUpperCase() === skuUpper);
        if (skuUpper) {
          setAdminStockOverride(skuUpper, rItem.newStock, rItem.newStock <= 0 ? 'Out of Stock' : 'Active');
        }
        await adjustCatalogStockInCloud({
          productId: cloudMatch?.productId || rItem.productId,
          productName: cloudMatch?.name || rItem.name,
          sku: rItem.sku,
          changeType: 'Return',
          quantityChange: rItem.quantityChanged,
          previousStock: rItem.previousStock,
          newStock: rItem.newStock,
          reason: `Order Cancelled (${orderNum})`,
          actorName: user?.fullName || 'Admin',
          actorEmail: user?.email || '',
          fallbackProduct: cloudMatch ? ({ ...cloudMatch } as Record<string, unknown>) : undefined,
        }).catch(() => false);
      }
      broadcastLiveSync(['inventory', 'products', 'orders'], 'admin');
    }
    if (sqlOk || cloudOk) {
      setSqlOrders((prev) =>
        prev.map((row) =>
          String(row.order_number || '').toUpperCase() === orderNum.toUpperCase()
            ? { ...row, order_status: nextStatus }
            : row
        )
      );
      notify(`Order updated to ${nextStatus}.`, 'success');
      load();
    } else {
      notify('Unable to update order status.', 'error');
    }
  };

  const pushModalTrackingUpdate = async (
    order: Record<string, unknown>,
    payload: {
      riderLat?: number;
      riderLng?: number;
      riderName?: string;
      riderPhone?: string;
      riderStatus?: string;
      customerLat?: number;
      customerLng?: number;
      landmarkLabel?: string;
      orderStatus?: OrderStatus;
      carrier?: string;
      trackingNumber?: string;
    },
    successMsg = 'Tracking & rider details updated.'
  ) => {
    setSavingModalTracking(true);
    const orderId = Number(order.id || 0);
    const orderNum = String(order.order_number || '');
    const nowIso = new Date().toISOString();
    let sqlOk = false;
    try {
      if (payload.carrier !== undefined || payload.trackingNumber !== undefined) {
        await apiFetch(`/api/admin/orders/${orderId > 0 ? orderId : 0}/shipping`, {
          method: 'PUT',
          body: JSON.stringify({
            carrier: payload.carrier ?? carrier,
            trackingNumber: payload.trackingNumber ?? trackingNumber,
            orderNumber: orderNum,
            fallbackOrder: order,
          }),
        }).catch(() => {});
      }
      await apiFetch(`/api/admin/orders/${orderId > 0 ? orderId : 0}/location`, {
        method: 'PUT',
        body: JSON.stringify({
          riderLat: payload.riderLat,
          riderLng: payload.riderLng,
          riderName: payload.riderName,
          riderPhone: payload.riderPhone,
          riderStatus: payload.riderStatus,
          customerLat: payload.customerLat,
          customerLng: payload.customerLng,
          orderStatus: payload.orderStatus,
          orderNumber: orderNum,
          fallbackOrder: order,
        }),
      });
      sqlOk = true;
    } catch {
      sqlOk = false;
    }

    const cloudOk = await updateCloudOrderTracking(orderNum, {
      riderLat: payload.riderLat ?? null,
      riderLng: payload.riderLng ?? null,
      riderName: payload.riderName,
      riderPhone: payload.riderPhone,
      riderStatus: payload.riderStatus,
      customerLat: payload.customerLat ?? null,
      customerLng: payload.customerLng ?? null,
      landmarkLabel: payload.landmarkLabel,
      orderStatus: payload.orderStatus,
      carrier: payload.carrier,
      trackingNumber: payload.trackingNumber,
      riderUpdatedAt: nowIso,
      fallbackOrder: order,
    });

    setSavingModalTracking(false);
    if (sqlOk || cloudOk) {
      notify(successMsg, 'success');
      load();
    } else {
      notify('Unable to save tracking update.', 'error');
    }
  };

  const handleGeocodeModalCustomer = async (order: Record<string, unknown>) => {
    const addrQuery = [
      order.shipping_address,
      order.city,
      order.province,
      order.postal_code,
      'Philippines',
    ]
      .filter(Boolean)
      .join(', ');
    setGeocodingModalCustomer(true);
    try {
      const res = await apiFetch<{
        lat: number;
        lng: number;
        formattedAddress: string;
        landmark?: string;
      }>('/api/maps/geocode', {
        method: 'POST',
        body: JSON.stringify({
          address: addrQuery,
          city: String(order.city || ''),
          province: String(order.province || ''),
          postalCode: String(order.postal_code || ''),
        }),
      });
      const detectedLm =
        res.landmark ||
        detectAddressLandmark({
          shippingAddress: String(order.shipping_address || ''),
          city: String(order.city || ''),
          province: String(order.province || ''),
          postalCode: String(order.postal_code || ''),
          lat: res.lat,
          lng: res.lng,
        });
      await pushModalTrackingUpdate(
        order,
        {
          customerLat: res.lat,
          customerLng: res.lng,
          landmarkLabel: detectedLm,
        },
        `Customer location & landmark pinned: ${detectedLm || res.formattedAddress}`
      );
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) dispatchGmpQuotaExceeded();
      notify(err instanceof Error ? err.message : 'Unable to geocode customer address.', 'error');
    } finally {
      setGeocodingModalCustomer(false);
    }
  };

  const statuses: OrderStatus[] = [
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

  const q = searchFilter.trim().toLowerCase();
  const filtered = orders.filter((o) => {
    if (!q) return true;
    return (
      String(o.customer_name || '').toLowerCase().includes(q) ||
      String(o.customer_phone || '').toLowerCase().includes(q) ||
      String(o.shipping_address || '').toLowerCase().includes(q) ||
      String(o.city || '').toLowerCase().includes(q) ||
      String(o.landmark_label || '').toLowerCase().includes(q) ||
      String(o.rider_name || '').toLowerCase().includes(q) ||
      String(o.order_number || '').toLowerCase().includes(q) ||
      getAdminOrderItemsPreview(o).toLowerCase().includes(q)
    );
  });

  const modalHasCustomerGps =
    selectedOrder &&
    selectedOrder.customer_lat !== null &&
    selectedOrder.customer_lat !== undefined &&
    selectedOrder.customer_lng !== null &&
    selectedOrder.customer_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.customer_lat)) &&
    Number.isFinite(Number(selectedOrder.customer_lng));

  const modalFallback = selectedOrder
    ? resolveFallbackLocationPoint({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
      })
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, label: STORE_ORIGIN.city, isEstimated: true, landmark: '' };

  const modalCustomerCoords = selectedOrder
    ? modalHasCustomerGps
      ? {
          lat: Number(selectedOrder.customer_lat),
          lng: Number(selectedOrder.customer_lng),
          isApproximate: false,
        }
      : {
          lat: modalFallback.lat,
          lng: modalFallback.lng,
          isApproximate: modalFallback.isEstimated,
        }
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, isApproximate: true };

  const modalRiderCoords =
    selectedOrder &&
    selectedOrder.rider_lat !== null &&
    selectedOrder.rider_lat !== undefined &&
    selectedOrder.rider_lng !== null &&
    selectedOrder.rider_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.rider_lat)) &&
    Number.isFinite(Number(selectedOrder.rider_lng))
      ? { lat: Number(selectedOrder.rider_lat), lng: Number(selectedOrder.rider_lng) }
      : null;

  const modalLandmark = selectedOrder
    ? String(selectedOrder.landmark_label || '') ||
      detectAddressLandmark({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
        lat: modalCustomerCoords.lat,
        lng: modalCustomerCoords.lng,
      })
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Customer Orders & Delivery Dispatch</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Click any customer order to directly inspect their full contact details, ordered products, live drop-off pin, and assigned delivering staff.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenTracking()}
          className="px-4 py-2 rounded-lg bg-[#00B14F]/15 border border-[#00B14F]/45 text-[#4ADE80] hover:bg-[#00B14F]/25 text-xs font-semibold inline-flex items-center gap-2"
        >
          <Navigation className="w-3 h-3" />
          Open Live Tracking Console →
        </button>
      </div>

      {/* Mobile, Tablet & Compact Laptop Stacked Order Cards */}
      <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3">
        {filtered.map((o) => {
          const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
          const itemsPreview = getAdminOrderItemsPreview(o);
          return (
            <div
              key={String(o.order_number)}
              onClick={() => openOrderModal(o)}
              className="bg-[#0F131C] border border-white/10 hover:border-[#0088FF]/45 rounded-xl p-4 space-y-3 text-xs cursor-pointer transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-white font-bold text-sm truncate">
                    {String(o.customer_name)}
                    {Number(o.is_simulated) === 1 && (
                      <span className="ml-1.5 text-[11px] font-normal text-amber-400">(Sim)</span>
                    )}
                  </p>
                  <p className="text-[#70BEFF] font-medium mt-0.5 line-clamp-2">{itemsPreview}</p>
                  {Boolean(o.landmark_label) && (
                    <p className="text-[11px] text-emerald-300 mt-0.5 inline-flex items-center gap-1">
                      <Landmark className="w-2.5 h-2.5 shrink-0" />
                      {String(o.landmark_label)}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {isDelivery ? 'Delivery' : 'Store Pick Up'} ·{' '}
                    {new Date(String(o.created_at)).toLocaleDateString('en-PH')}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="font-mono font-bold text-white tabular-nums">
                    {formatPHP(Number(o.total_centavos))}
                  </p>
                  <p className="text-[11px] text-emerald-400 font-medium mt-0.5">
                    {o.rider_name ? `Rider: ${String(o.rider_name)}` : isDelivery ? 'Needs Rider' : 'Store Counter'}
                  </p>
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="text-[11px] text-slate-300">
                  Pay: {String(o.payment_status)}
                </div>
                <select
                  value={String(o.order_status)}
                  onChange={(e) => void handleStatusChange(o, e.target.value as OrderStatus)}
                  className="bg-[#07090E] border border-white/15 rounded px-2 py-1 text-xs text-white"
                >
                  {statuses.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div
                className="flex flex-wrap items-center justify-end gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => openOrderModal(o)}
                  className="px-3 py-1.5 rounded bg-[#0088FF]/15 border border-[#0088FF]/45 text-[#70BEFF] hover:bg-[#0088FF]/25 font-semibold inline-flex items-center gap-1"
                >
                  <MapPin className="w-2.5 h-2.5" />
                  Customer Info & Track
                </button>
                <button
                  type="button"
                  onClick={() => downloadOrderInvoicePDF(o as never)}
                  className="px-3 py-1.5 rounded border border-white/15 text-slate-200 hover:bg-white/5 inline-flex items-center gap-1"
                >
                  <Download className="w-2.5 h-2.5" />
                  Invoice
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Desktop Table (Customer Name + Ordered Products First) */}
      <div className="hidden xl:block bg-[#0F131C] border border-white/10 rounded-xl overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 text-slate-400">
            <tr>
              <th className="py-3 px-4">Customer & Drop-Off</th>
              <th className="py-3 px-4">Ordered Products</th>
              <th className="py-3 px-4">Staff / Rider</th>
              <th className="py-3 px-4 text-right">Total</th>
              <th className="py-3 px-4">Payment</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Track & Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/8">
            {filtered.map((o) => {
              const isDelivery = String(o.shipping_method) !== 'Store Pick Up';
              const itemsPreview = getAdminOrderItemsPreview(o);
              return (
                <tr
                  key={String(o.order_number)}
                  onClick={() => openOrderModal(o)}
                  className="hover:bg-white/[0.03] cursor-pointer transition-colors"
                >
                  <td className="py-3 px-4 max-w-[230px]">
                    <p className="text-white font-semibold truncate">
                      {String(o.customer_name)}
                      {Number(o.is_simulated) === 1 && (
                        <span className="ml-1.5 text-[10px] text-amber-400">(Sim)</span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {String(o.customer_phone)} · {String(o.city || 'Davao City')}
                    </p>
                    {Boolean(o.landmark_label) && (
                      <p className="text-[11px] text-emerald-300 truncate inline-flex items-center gap-1 mt-0.5 max-w-full">
                        <Landmark className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{String(o.landmark_label)}</span>
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-4 max-w-[270px]">
                    <p className="text-slate-100 font-medium line-clamp-2">{itemsPreview}</p>
                    <p className="text-[10px] text-slate-500 mt-0.5">
                      {new Date(String(o.created_at)).toLocaleDateString('en-PH')} ·{' '}
                      {isDelivery ? 'Delivery' : 'Store Pick Up'}
                    </p>
                  </td>
                  <td className="py-3 px-4">
                    {!isDelivery ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                        <Store className="w-2.5 h-2.5" />
                        Store Pick Up
                      </span>
                    ) : (
                      <div>
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            o.rider_name ? 'text-[#4ADE80]' : 'text-amber-300'
                          }`}
                        >
                          <Bike className="w-2.5 h-2.5" />
                          {o.rider_name ? String(o.rider_name) : 'Unassigned Rider'}
                        </span>
                        {Boolean(o.rider_status) && (
                          <p className="text-[11px] text-slate-400 mt-0.5">{String(o.rider_status)}</p>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-white">
                    {formatPHP(Number(o.total_centavos))}
                  </td>
                  <td className="py-3 px-4 text-slate-300">
                    <span>{String(o.payment_status)}</span>
                    {Boolean(o.payment_method) && (
                      <span className="block text-[11px] text-slate-400">{String(o.payment_method)}</span>
                    )}
                  </td>
                  <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                    <select
                      value={String(o.order_status)}
                      onChange={(e) => void handleStatusChange(o, e.target.value as OrderStatus)}
                      className="bg-[#07090E] border border-white/15 rounded px-2 py-1 text-xs text-white"
                    >
                      {statuses.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td
                    className="py-3 px-4 text-right space-x-2 whitespace-nowrap"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => openOrderModal(o)}
                      className="px-2.5 py-1 rounded bg-[#0088FF]/15 border border-[#0088FF]/40 text-[#70BEFF] hover:bg-[#0088FF]/25 inline-flex items-center gap-1 font-medium"
                    >
                      <MapPin className="w-2.5 h-2.5" />
                      Details & Track
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadOrderInvoicePDF(o as never)}
                      className="px-2 py-1 rounded text-slate-300 hover:text-white inline-flex items-center gap-1"
                    >
                      <Download className="w-2.5 h-2.5" />
                      Invoice
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Unified Direct Modal: Customer Details + Ordered Products + Live Tracking */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80">
          <div className="w-full max-w-4xl bg-[#0F131C] border border-white/15 rounded-2xl p-4 sm:p-6 space-y-5 max-h-[92dvh] overflow-y-auto">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg sm:text-xl font-bold text-white break-words">
                    {String(selectedOrder.customer_name)}
                  </h3>
                  <span className="px-2.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-semibold text-emerald-300">
                    {String(selectedOrder.order_status)}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5 break-all">
                  Ref: <span className="font-mono text-slate-300">{String(selectedOrder.order_number)}</span> · Placed{' '}
                  {new Date(String(selectedOrder.created_at)).toLocaleString('en-PH')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {String(selectedOrder.shipping_method) !== 'Store Pick Up' && (
                  <button
                    type="button"
                    onClick={() => {
                      const num = String(selectedOrder.order_number);
                      setSelectedOrderNumber(null);
                      onOpenTracking(num);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-[#00B14F]/15 border border-[#00B14F]/45 text-[#4ADE80] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#00B14F]/25"
                  >
                    <Navigation className="w-3 h-3" />
                    Full Tracking Console
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => downloadOrderInvoicePDF(selectedOrder as never)}
                  className="px-3 py-1.5 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5 inline-flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  Invoice
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedOrderNumber(null)}
                  aria-label="Close order details"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/5 shrink-0"
                >
                  <X className="w-3 h-3" />
                  <span>Close</span>
                </button>
              </div>
            </div>

            {/* Customer Details & Ordered Products */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="bg-[#07090E] border border-white/10 rounded-xl p-4 space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Customer Information & Drop-Off Location
                </p>
                <p className="text-white font-semibold text-sm">{String(selectedOrder.customer_name)}</p>
                <p className="text-slate-300">
                  Email: <span className="text-white font-mono">{String(selectedOrder.customer_email)}</span>
                </p>
                <p className="text-slate-300">
                  Phone: <span className="text-white font-mono">{String(selectedOrder.customer_phone)}</span>
                </p>
                <p className="text-slate-300 leading-relaxed">
                  Address:{' '}
                  <span className="text-white">
                    {String(selectedOrder.shipping_address)}, {String(selectedOrder.city)},{' '}
                    {String(selectedOrder.province)} {String(selectedOrder.postal_code)}
                  </span>
                </p>
                {modalLandmark && (
                  <p className="text-emerald-300 font-medium inline-flex items-center gap-1.5">
                    <Landmark className="w-3 h-3 text-emerald-400 shrink-0" />
                    Landmark: {modalLandmark}
                  </p>
                )}
                {Boolean(selectedOrder.order_notes) && (
                  <p className="text-amber-300">Notes: {String(selectedOrder.order_notes)}</p>
                )}
              </div>

              <div className="bg-[#07090E] border border-white/10 rounded-xl p-4 space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Ordered Products ({((selectedOrder.items as Record<string, unknown>[]) || []).length} item line/s)
                </p>
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {((selectedOrder.items as Record<string, unknown>[]) || []).map((it, idx) => (
                    <div key={String(it.id ?? idx)} className="flex justify-between gap-2 text-slate-200">
                      <span>
                        <strong className="text-white">{String(it.product_name)}</strong> × {String(it.quantity)}
                      </span>
                      <span className="font-mono shrink-0">
                        {formatPHP(Number(it.line_total_centavos))}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="border-t border-white/10 pt-2 space-y-1 text-slate-400">
                  <div className="flex justify-between">
                    <span>Shipping ({String(selectedOrder.shipping_method || 'Delivery')})</span>
                    <span className="font-mono text-white">
                      {Number(selectedOrder.shipping_fee_centavos) === 0
                        ? 'Free'
                        : formatPHP(Number(selectedOrder.shipping_fee_centavos))}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-white">
                    <span>Total Paid / Due</span>
                    <span className="font-mono text-emerald-400">
                      {formatPHP(Number(selectedOrder.total_centavos))}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Live Delivery Tracking + Staff Rider Assignment */}
            {String(selectedOrder.shipping_method) === 'Store Pick Up' ? (
              <StoreHubLocationMap
                orderNumber={String(selectedOrder.order_number)}
                subtitle={`Store Pick Up · ${String(selectedOrder.customer_name || 'Customer')} (${String(selectedOrder.order_status || 'Pending')})`}
              />
            ) : (
              <div className="space-y-4">
                <GrabStyleTrackingMap
                  mode="admin"
                  orderNumber={String(selectedOrder.order_number)}
                  orderStatus={String(selectedOrder.order_status)}
                  customerName={String(selectedOrder.customer_name || 'Customer')}
                  customerAddress={`${String(selectedOrder.shipping_address || '')}, ${String(selectedOrder.city || '')}, ${String(selectedOrder.province || '')} ${String(selectedOrder.postal_code || '')}`}
                  customerPhone={String(selectedOrder.customer_phone || '')}
                  landmarkLabel={modalLandmark}
                  customerCoords={modalCustomerCoords}
                  riderCoords={modalRiderCoords}
                  riderName={riderName || String(selectedOrder.rider_name || '')}
                  riderPhone={riderPhone || String(selectedOrder.rider_phone || '')}
                  riderStatus={riderStatus || String(selectedOrder.rider_status || '')}
                  riderUpdatedAt={
                    selectedOrder.rider_updated_at ? String(selectedOrder.rider_updated_at) : null
                  }
                  pinClickTarget={modalPinMode}
                  onMapClickRiderPosition={(coords) => {
                    void pushModalTrackingUpdate(
                      selectedOrder,
                      {
                        riderLat: Number(coords.lat.toFixed(6)),
                        riderLng: Number(coords.lng.toFixed(6)),
                        riderName: riderName.trim() || 'DTB Rider',
                        riderPhone: riderPhone.trim(),
                        riderStatus,
                        orderStatus:
                          riderStatus === 'Delivered'
                            ? 'Delivered'
                            : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                            ? 'Out for Delivery'
                            : undefined,
                      },
                      'Staff/Rider live pin moved on map.'
                    );
                  }}
                  onMapClickCustomerPosition={(coords) => {
                    const nextLm = detectAddressLandmark({
                      shippingAddress: String(selectedOrder.shipping_address || ''),
                      city: String(selectedOrder.city || ''),
                      province: String(selectedOrder.province || ''),
                      postalCode: String(selectedOrder.postal_code || ''),
                      lat: coords.lat,
                      lng: coords.lng,
                    });
                    void pushModalTrackingUpdate(
                      selectedOrder,
                      {
                        customerLat: Number(coords.lat.toFixed(6)),
                        customerLng: Number(coords.lng.toFixed(6)),
                        landmarkLabel: nextLm,
                      },
                      `Customer drop-off pin updated (${nextLm || 'Pinned'}).`
                    );
                  }}
                />

                <div className="bg-[#07090E] border border-white/10 rounded-xl p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-white">
                      Assign Delivering Staff / Rider & Adjust Pins
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex rounded-lg border border-white/15 bg-[#0F131C] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setModalPinMode('rider')}
                          className={`px-2.5 py-1 rounded ${
                            modalPinMode === 'rider'
                              ? 'bg-[#00B14F] text-white font-semibold'
                              : 'text-slate-300'
                          }`}
                        >
                          Tap Map = Move Staff Rider
                        </button>
                        <button
                          type="button"
                          onClick={() => setModalPinMode('customer')}
                          className={`px-2.5 py-1 rounded ${
                            modalPinMode === 'customer'
                              ? 'bg-amber-500 text-black font-semibold'
                              : 'text-slate-300'
                          }`}
                        >
                          Tap Map = Adjust Customer Pin
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={geocodingModalCustomer}
                        onClick={() => void handleGeocodeModalCustomer(selectedOrder)}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1 font-medium"
                      >
                        <MapPin className="w-2.5 h-2.5" />
                        {geocodingModalCustomer ? 'Locating...' : 'Pin Customer Address'}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {staffMembers.length > 0 && (
                      <div>
                        <label className="block text-slate-400 mb-1">Assign Active Staff</label>
                        <select
                          value=""
                          onChange={(e) => {
                            const chosen = staffMembers.find(
                              (m) => String(m.email) === e.target.value
                            );
                            if (chosen) {
                              setRiderName(String(chosen.full_name || chosen.username || ''));
                              if (chosen.phone) setRiderPhone(String(chosen.phone));
                            }
                          }}
                          className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white"
                        >
                          <option value="">Pick Staff Member...</option>
                          {staffMembers.map((m) => (
                            <option key={String(m.id || m.email)} value={String(m.email)}>
                              {String(m.full_name)} ({String(m.role)})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className="block text-slate-400 mb-1">Staff / Rider Name</label>
                      <input
                        type="text"
                        value={riderName}
                        onChange={(e) => setRiderName(e.target.value)}
                        placeholder="Delivering staff name"
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Staff / Rider Phone</label>
                      <input
                        type="text"
                        value={riderPhone}
                        onChange={(e) => setRiderPhone(e.target.value)}
                        placeholder="+63 9XX XXX XXXX"
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Delivery Stage</label>
                      <select
                        value={riderStatus}
                        onChange={(e) => setRiderStatus(e.target.value)}
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white"
                      >
                        {ADMIN_RIDER_STAGES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div>
                      <label className="block text-slate-400 mb-1">Courier / Fleet</label>
                      <input
                        type="text"
                        value={carrier}
                        onChange={(e) => setCarrier(e.target.value)}
                        placeholder="DTB Rider / LBC / J&T"
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Tracking Reference</label>
                      <input
                        type="text"
                        value={trackingNumber}
                        onChange={(e) => setTrackingNumber(e.target.value)}
                        placeholder="Optional waybill #"
                        className="w-full bg-[#0F131C] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={savingModalTracking}
                      onClick={() =>
                        void pushModalTrackingUpdate(selectedOrder, {
                          riderName: riderName.trim() || 'DTB Express Rider',
                          riderPhone: riderPhone.trim(),
                          riderStatus,
                          riderLat: modalRiderCoords?.lat ?? STORE_ORIGIN.lat,
                          riderLng: modalRiderCoords?.lng ?? STORE_ORIGIN.lng,
                          carrier: carrier.trim(),
                          trackingNumber: trackingNumber.trim(),
                          orderStatus:
                            riderStatus === 'Delivered'
                              ? 'Delivered'
                              : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                              ? 'Out for Delivery'
                              : undefined,
                        })
                      }
                      className="px-4 py-2 rounded-lg bg-[#0088FF] hover:bg-[#0073DB] text-white font-semibold disabled:opacity-50"
                    >
                      {savingModalTracking ? 'Saving...' : 'Save Rider & Tracking'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function AdminTrackingModule({
  searchFilter,
  focusedOrderNumber,
}: {
  searchFilter: string;
  focusedOrderNumber: string | null;
}) {
  const { user, notify } = useApp();
  const { cloudOrders, reconcileOrdersToCloud, updateCloudOrderTracking } = useFirebase();
  const [sqlOrders, setSqlOrders] = useState<Record<string, unknown>[]>([]);
  const [staffMembers, setStaffMembers] = useState<Record<string, unknown>[]>([]);
  const [selectedOrderNumber, setSelectedOrderNumber] = useState<string | null>(focusedOrderNumber);
  const [riderName, setRiderName] = useState('');
  const [riderPhone, setRiderPhone] = useState('');
  const [riderStatus, setRiderStatus] = useState('Out for Delivery');
  const [pinClickTarget, setPinClickTarget] = useState<'rider' | 'customer'>('rider');
  const [liveGpsActive, setLiveGpsActive] = useState(false);
  const [autoSimActive, setAutoSimActive] = useState(false);
  const [geocodingCustomer, setGeocodingCustomer] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const routePointsRef = useRef<{ lat: number; lng: number }[]>([]);
  const simIndexRef = useRef(0);

  const orders = useMemo(
    () =>
      mergeAdminOrdersWithCloud(sqlOrders, cloudOrders).filter(
        (o) => String(o.shipping_method || '') !== 'Store Pick Up'
      ),
    [sqlOrders, cloudOrders]
  );

  const load = () => {
    apiFetch<Record<string, unknown>[]>('/api/admin/orders')
      .then((res) => {
        setSqlOrders(res);
        void reconcileOrdersToCloud(res).catch(() => {});
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
    apiFetch<{ staffMembers?: Record<string, unknown>[] }>('/api/admin/staff')
      .then((res) => {
        if (Array.isArray(res.staffMembers)) {
          setStaffMembers(
            res.staffMembers.filter((m) => String(m.status || 'active') === 'active')
          );
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (focusedOrderNumber) {
      setSelectedOrderNumber(focusedOrderNumber);
    }
  }, [focusedOrderNumber]);

  useEffect(() => {
    if (orders.length === 0) return;
    setSelectedOrderNumber((prev) => {
      if (focusedOrderNumber && orders.some((o) => String(o.order_number) === focusedOrderNumber)) {
        return focusedOrderNumber;
      }
      if (prev && orders.some((o) => String(o.order_number) === prev)) {
        return prev;
      }
      const activeFirst =
        orders.find(
          (o) => !['Delivered', 'Cancelled', 'Refunded'].includes(String(o.order_status))
        ) || orders[0];
      return activeFirst ? String(activeFirst.order_number) : null;
    });
  }, [orders, focusedOrderNumber]);

  useLiveSync(['orders', 'payments'], load);

  const q = searchFilter.trim().toLowerCase();
  const filtered = orders.filter((o) => {
    if (!q) return true;
    return (
      String(o.customer_name || '').toLowerCase().includes(q) ||
      String(o.shipping_address || '').toLowerCase().includes(q) ||
      String(o.city || '').toLowerCase().includes(q) ||
      String(o.landmark_label || '').toLowerCase().includes(q) ||
      String(o.rider_name || '').toLowerCase().includes(q) ||
      String(o.order_number || '').toLowerCase().includes(q) ||
      getAdminOrderItemsPreview(o).toLowerCase().includes(q)
    );
  });

  const selectedOrder =
    filtered.find((o) => String(o.order_number) === selectedOrderNumber) ||
    orders.find((o) => String(o.order_number) === selectedOrderNumber) ||
    null;

  useEffect(() => {
    if (!selectedOrder) return;
    setRiderName(
      selectedOrder.rider_name ? String(selectedOrder.rider_name) : user?.fullName || 'DTB Rider'
    );
    setRiderPhone(selectedOrder.rider_phone ? String(selectedOrder.rider_phone) : '');
    setRiderStatus(
      selectedOrder.rider_status ? String(selectedOrder.rider_status) : 'Out for Delivery'
    );
    simIndexRef.current = 0;
    setAutoSimActive(false);
  }, [selectedOrder?.order_number]);

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const pushLocationUpdate = async (
    targetOrder: Record<string, unknown>,
    payload: {
      riderLat?: number;
      riderLng?: number;
      riderHeading?: number;
      riderName?: string;
      riderPhone?: string;
      riderStatus?: string;
      customerLat?: number;
      customerLng?: number;
      landmarkLabel?: string;
      orderStatus?: OrderStatus;
    },
    silent = false
  ) => {
    setSavingLocation(true);
    const orderId = Number(targetOrder.id || 0);
    const orderNumber = String(targetOrder.order_number || '');
    const nowIso = new Date().toISOString();
    let sqlOk = false;

    try {
      try {
        await apiFetch(`/api/admin/orders/${orderId > 0 ? orderId : 0}/location`, {
          method: 'PUT',
          body: JSON.stringify({
            ...payload,
            orderNumber,
            fallbackOrder: targetOrder,
          }),
        });
        sqlOk = true;
      } catch {
        sqlOk = false;
      }

      const cloudOk = await updateCloudOrderTracking(orderNumber, {
        riderLat: payload.riderLat ?? null,
        riderLng: payload.riderLng ?? null,
        riderHeading: payload.riderHeading ?? null,
        riderName: payload.riderName,
        riderPhone: payload.riderPhone,
        riderStatus: payload.riderStatus,
        customerLat: payload.customerLat ?? null,
        customerLng: payload.customerLng ?? null,
        landmarkLabel: payload.landmarkLabel,
        orderStatus: payload.orderStatus,
        riderUpdatedAt: nowIso,
        fallbackOrder: targetOrder,
      });

      if (!sqlOk && !cloudOk) {
        if (!silent) notify('Unable to sync tracking update.', 'error');
        return;
      }
      if (!silent) {
        notify('Live tracking updated across Customer, Staff & Admin.', 'success');
      }
      load();
    } catch (err: unknown) {
      if (!silent) {
        notify(err instanceof Error ? err.message : 'Unable to update tracking location.', 'error');
      }
    } finally {
      setSavingLocation(false);
    }
  };

  const stopLiveGps = () => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setLiveGpsActive(false);
  };

  const toggleLiveGps = () => {
    if (!selectedOrder) return;
    if (liveGpsActive) {
      stopLiveGps();
      notify('Live Rider GPS broadcast stopped.', 'info');
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      notify('Geolocation is not available in this browser.', 'error');
      return;
    }
    setLiveGpsActive(true);
    const snapshot = selectedOrder;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        void pushLocationUpdate(
          snapshot,
          {
            riderLat: Number(pos.coords.latitude.toFixed(6)),
            riderLng: Number(pos.coords.longitude.toFixed(6)),
            riderHeading: pos.coords.heading ?? 0,
            riderName: riderName.trim() || user?.fullName || 'DTB Rider',
            riderPhone: riderPhone.trim(),
            riderStatus,
            orderStatus:
              riderStatus === 'Delivered'
                ? 'Delivered'
                : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                ? 'Out for Delivery'
                : undefined,
          },
          true
        );
      },
      (err) => {
        stopLiveGps();
        notify(
          err.code === err.PERMISSION_DENIED
            ? 'GPS permission denied. Tap anywhere on the map to place the rider manually.'
            : 'Unable to watch GPS position.',
          'error'
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
    notify('Broadcasting live rider GPS to customer map.', 'success');
  };

  const stepAlongRoute = () => {
    if (!selectedOrder) return;
    const pts = routePointsRef.current;
    if (pts.length >= 2) {
      const nextIdx = Math.min(pts.length - 1, simIndexRef.current + Math.max(1, Math.floor(pts.length / 8)));
      simIndexRef.current = nextIdx;
      const target = pts[nextIdx];
      const nextRiderStatus = nextIdx >= pts.length - 1 ? 'Arriving Soon' : riderStatus;
      setRiderStatus(nextRiderStatus);
      void pushLocationUpdate(selectedOrder, {
        riderLat: Number(target.lat.toFixed(6)),
        riderLng: Number(target.lng.toFixed(6)),
        riderName: riderName.trim() || user?.fullName || 'DTB Rider',
        riderPhone: riderPhone.trim(),
        riderStatus: nextRiderStatus,
        orderStatus: 'Out for Delivery',
      });
    } else {
      const fb = resolveFallbackLocationPoint({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
      });
      const cLat =
        selectedOrder.customer_lat !== null && selectedOrder.customer_lat !== undefined
          ? Number(selectedOrder.customer_lat)
          : fb.lat;
      const cLng =
        selectedOrder.customer_lng !== null && selectedOrder.customer_lng !== undefined
          ? Number(selectedOrder.customer_lng)
          : fb.lng;
      const curLat =
        selectedOrder.rider_lat !== null && selectedOrder.rider_lat !== undefined
          ? Number(selectedOrder.rider_lat)
          : STORE_ORIGIN.lat;
      const curLng =
        selectedOrder.rider_lng !== null && selectedOrder.rider_lng !== undefined
          ? Number(selectedOrder.rider_lng)
          : STORE_ORIGIN.lng;
      const nextLat = Number((curLat + (cLat - curLat) * 0.35).toFixed(6));
      const nextLng = Number((curLng + (cLng - curLng) * 0.35).toFixed(6));
      void pushLocationUpdate(selectedOrder, {
        riderLat: nextLat,
        riderLng: nextLng,
        riderName: riderName.trim() || user?.fullName || 'DTB Rider',
        riderPhone: riderPhone.trim(),
        riderStatus: 'Out for Delivery',
        orderStatus: 'Out for Delivery',
      });
    }
  };

  useEffect(() => {
    if (!autoSimActive || !selectedOrder) return;
    const timer = window.setInterval(() => {
      const pts = routePointsRef.current;
      if (pts.length >= 2 && simIndexRef.current >= pts.length - 1) {
        setAutoSimActive(false);
        return;
      }
      stepAlongRoute();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [autoSimActive, selectedOrder?.order_number, riderName, riderPhone, riderStatus]);

  const handleGeocodeCustomer = async () => {
    if (!selectedOrder) return;
    const addrQuery = [
      selectedOrder.shipping_address,
      selectedOrder.city,
      selectedOrder.province,
      selectedOrder.postal_code,
      'Philippines',
    ]
      .filter(Boolean)
      .join(', ');
    setGeocodingCustomer(true);
    try {
      const res = await apiFetch<{
        lat: number;
        lng: number;
        formattedAddress: string;
        landmark?: string;
      }>('/api/maps/geocode', {
        method: 'POST',
        body: JSON.stringify({
          address: addrQuery,
          city: String(selectedOrder.city || ''),
          province: String(selectedOrder.province || ''),
          postalCode: String(selectedOrder.postal_code || ''),
        }),
      });
      const detectedLm =
        res.landmark ||
        detectAddressLandmark({
          shippingAddress: String(selectedOrder.shipping_address || ''),
          city: String(selectedOrder.city || ''),
          province: String(selectedOrder.province || ''),
          postalCode: String(selectedOrder.postal_code || ''),
          lat: res.lat,
          lng: res.lng,
        });
      await pushLocationUpdate(selectedOrder, {
        customerLat: res.lat,
        customerLng: res.lng,
        landmarkLabel: detectedLm,
      });
      notify(`Customer location & landmark pinned: ${detectedLm || res.formattedAddress}`, 'success');
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) dispatchGmpQuotaExceeded();
      notify(err instanceof Error ? err.message : 'Unable to geocode customer address.', 'error');
    } finally {
      setGeocodingCustomer(false);
    }
  };

  const hasCustomerGps =
    selectedOrder &&
    selectedOrder.customer_lat !== null &&
    selectedOrder.customer_lat !== undefined &&
    selectedOrder.customer_lng !== null &&
    selectedOrder.customer_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.customer_lat)) &&
    Number.isFinite(Number(selectedOrder.customer_lng));

  const fallbackPoint = selectedOrder
    ? resolveFallbackLocationPoint({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
      })
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, label: STORE_ORIGIN.city, isEstimated: true, landmark: '' };

  const activeCustomerCoords = selectedOrder
    ? hasCustomerGps
      ? {
          lat: Number(selectedOrder.customer_lat),
          lng: Number(selectedOrder.customer_lng),
          isApproximate: false,
        }
      : {
          lat: fallbackPoint.lat,
          lng: fallbackPoint.lng,
          isApproximate: fallbackPoint.isEstimated,
        }
    : { lat: STORE_ORIGIN.lat, lng: STORE_ORIGIN.lng, isApproximate: true };

  const activeRiderCoords =
    selectedOrder &&
    selectedOrder.rider_lat !== null &&
    selectedOrder.rider_lat !== undefined &&
    selectedOrder.rider_lng !== null &&
    selectedOrder.rider_lng !== undefined &&
    Number.isFinite(Number(selectedOrder.rider_lat)) &&
    Number.isFinite(Number(selectedOrder.rider_lng))
      ? { lat: Number(selectedOrder.rider_lat), lng: Number(selectedOrder.rider_lng) }
      : null;

  const activeLandmark = selectedOrder
    ? String(selectedOrder.landmark_label || '') ||
      detectAddressLandmark({
        shippingAddress: String(selectedOrder.shipping_address || ''),
        city: String(selectedOrder.city || ''),
        province: String(selectedOrder.province || ''),
        postalCode: String(selectedOrder.postal_code || ''),
        lat: activeCustomerCoords.lat,
        lng: activeCustomerCoords.lng,
      })
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-white flex items-center gap-2">
            <Navigation className="w-4 h-4 text-[#00B14F]" />
            Admin Live Delivery & Rider Tracking
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Monitor both every customer's exact drop-off location & landmark and the live GPS position of the assigned Staff Rider delivering the order.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3.5 py-2 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5 inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-2.5 h-2.5" />
          Refresh Tracking
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-[#0F131C] border border-white/10 rounded-xl p-10 text-center text-xs text-slate-400 space-y-2">
          <MapPin className="w-4 h-4 text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-white">No Door-to-Door Delivery orders found</p>
          <p>When customers place delivery orders, their live locations and assigned riders appear here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Queue: Customer Name + Ordered Products + Landmark + Rider */}
          <div className="lg:col-span-4 space-y-2.5 lg:max-h-[700px] lg:overflow-y-auto pr-1">
            {filtered.map((o) => {
              const isSelected = String(o.order_number) === String(selectedOrder?.order_number);
              const pinned = o.customer_lat !== null && o.customer_lat !== undefined;
              const lm =
                String(o.landmark_label || '') ||
                detectAddressLandmark({
                  shippingAddress: String(o.shipping_address || ''),
                  city: String(o.city || ''),
                  province: String(o.province || ''),
                });
              return (
                <button
                  key={String(o.order_number)}
                  type="button"
                  onClick={() => {
                    stopLiveGps();
                    setSelectedOrderNumber(String(o.order_number));
                  }}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors text-xs space-y-1.5 ${
                    isSelected
                      ? 'bg-[#101B16] border-[#00B14F] ring-1 ring-[#00B14F]/40'
                      : 'bg-[#0F131C] border-white/10 hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white truncate">{String(o.customer_name)}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                        o.order_status === 'Delivered'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : o.order_status === 'Out for Delivery'
                          ? 'bg-[#00B14F]/20 text-[#4ADE80]'
                          : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      {String(o.order_status)}
                    </span>
                  </div>
                  <p className="text-[#70BEFF] font-medium line-clamp-2">
                    {getAdminOrderItemsPreview(o)}
                  </p>
                  {lm && (
                    <p className="text-[11px] text-emerald-300 truncate inline-flex items-center gap-1 max-w-full">
                      <Landmark className="w-2.5 h-2.5 shrink-0" />
                      <span className="truncate">{lm}</span>
                    </p>
                  )}
                  <p className="text-slate-400 truncate">
                    {String(o.shipping_address)}, {String(o.city)}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <span className={o.rider_name ? 'text-[#4ADE80]' : 'text-amber-300'}>
                      <UserCheck className="w-2.5 h-2.5 inline mr-1" />
                      {o.rider_name ? String(o.rider_name) : 'Unassigned'}
                    </span>
                    <span className={pinned ? 'text-emerald-400' : 'text-amber-300'}>
                      {pinned ? 'GPS Pinned' : 'Approx. Pin'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Live Map + Staff Rider Assignment & Dispatch */}
          {selectedOrder && (
            <div className="lg:col-span-8 space-y-4 min-w-0">
              <GrabStyleTrackingMap
                mode="admin"
                orderNumber={String(selectedOrder.order_number)}
                orderStatus={String(selectedOrder.order_status)}
                customerName={String(selectedOrder.customer_name || 'Customer')}
                customerAddress={`${String(selectedOrder.shipping_address || '')}, ${String(selectedOrder.city || '')}, ${String(selectedOrder.province || '')} ${String(selectedOrder.postal_code || '')}`}
                customerPhone={String(selectedOrder.customer_phone || '')}
                landmarkLabel={activeLandmark}
                customerCoords={activeCustomerCoords}
                riderCoords={activeRiderCoords}
                riderName={riderName}
                riderPhone={riderPhone}
                riderStatus={riderStatus}
                riderUpdatedAt={
                  selectedOrder.rider_updated_at ? String(selectedOrder.rider_updated_at) : null
                }
                pinClickTarget={pinClickTarget}
                onMapClickRiderPosition={(coords) => {
                  void pushLocationUpdate(selectedOrder, {
                    riderLat: Number(coords.lat.toFixed(6)),
                    riderLng: Number(coords.lng.toFixed(6)),
                    riderName: riderName.trim() || user?.fullName || 'DTB Rider',
                    riderPhone: riderPhone.trim(),
                    riderStatus,
                    orderStatus:
                      riderStatus === 'Delivered'
                        ? 'Delivered'
                        : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                        ? 'Out for Delivery'
                        : undefined,
                  });
                }}
                onMapClickCustomerPosition={(coords) => {
                  const nextLm = detectAddressLandmark({
                    shippingAddress: String(selectedOrder.shipping_address || ''),
                    city: String(selectedOrder.city || ''),
                    province: String(selectedOrder.province || ''),
                    postalCode: String(selectedOrder.postal_code || ''),
                    lat: coords.lat,
                    lng: coords.lng,
                  });
                  void pushLocationUpdate(selectedOrder, {
                    customerLat: Number(coords.lat.toFixed(6)),
                    customerLng: Number(coords.lng.toFixed(6)),
                    landmarkLabel: nextLm,
                  });
                }}
                onRoutePathReady={(pts) => {
                  routePointsRef.current = pts;
                }}
              />

              <div className="bg-[#0F131C] border border-white/10 rounded-xl p-4 sm:p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-white">
                      {String(selectedOrder.customer_name)} — {getAdminOrderItemsPreview(selectedOrder)}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Contact: <span className="font-mono text-slate-200">{String(selectedOrder.customer_phone)}</span> ·{' '}
                      {activeLandmark || `${String(selectedOrder.city)}, ${String(selectedOrder.province)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-white/15 bg-[#07090E] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setPinClickTarget('rider')}
                        className={`px-2.5 py-1 rounded ${
                          pinClickTarget === 'rider'
                            ? 'bg-[#00B14F] text-white font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Tap Map = Move Rider
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinClickTarget('customer')}
                        className={`px-2.5 py-1 rounded ${
                          pinClickTarget === 'customer'
                            ? 'bg-amber-500 text-black font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Tap Map = Customer Pin
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleGeocodeCustomer}
                      disabled={geocodingCustomer}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 inline-flex items-center gap-1.5 font-medium"
                    >
                      <MapPin className="w-2.5 h-2.5" />
                      {geocodingCustomer ? 'Locating Address...' : 'Auto-Pin Customer Address'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {staffMembers.length > 0 && (
                    <div>
                      <label className="block text-slate-400 mb-1">Assign Staff Account</label>
                      <select
                        value=""
                        onChange={(e) => {
                          const chosen = staffMembers.find((m) => String(m.email) === e.target.value);
                          if (chosen) {
                            setRiderName(String(chosen.full_name || chosen.username || ''));
                            if (chosen.phone) setRiderPhone(String(chosen.phone));
                          }
                        }}
                        className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                      >
                        <option value="">Choose Staff...</option>
                        {staffMembers.map((m) => (
                          <option key={String(m.id || m.email)} value={String(m.email)}>
                            {String(m.full_name)} ({String(m.role)})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block text-slate-400 mb-1">Delivering Staff / Rider</label>
                    <input
                      type="text"
                      value={riderName}
                      onChange={(e) => setRiderName(e.target.value)}
                      placeholder="Staff or rider name"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Rider Contact #</label>
                    <input
                      type="text"
                      value={riderPhone}
                      onChange={(e) => setRiderPhone(e.target.value)}
                      placeholder="+63 9XX XXX XXXX"
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Delivery Stage</label>
                    <select
                      value={riderStatus}
                      onChange={(e) => setRiderStatus(e.target.value)}
                      className="w-full bg-[#07090E] border border-white/15 rounded-lg px-3 py-2 text-white"
                    >
                      {ADMIN_RIDER_STAGES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={toggleLiveGps}
                    className={`px-3.5 py-2 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      liveGpsActive
                        ? 'bg-red-500/20 border border-red-500/50 text-red-300 hover:bg-red-500/30'
                        : 'bg-[#00B14F] text-white hover:bg-[#009A44]'
                    }`}
                  >
                    <LocateFixed className={`w-2.5 h-2.5 ${liveGpsActive ? 'animate-pulse' : ''}`} />
                    {liveGpsActive ? 'Stop GPS Broadcast' : 'Broadcast Rider GPS'}
                  </button>

                  <button
                    type="button"
                    onClick={stepAlongRoute}
                    disabled={savingLocation}
                    className="px-3.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium inline-flex items-center gap-1.5"
                  >
                    <Navigation className="w-2.5 h-2.5" />
                    Step Rider Along Route
                  </button>

                  <button
                    type="button"
                    onClick={() => setAutoSimActive((v) => !v)}
                    className={`px-3.5 py-2 rounded-lg border font-medium inline-flex items-center gap-1.5 ${
                      autoSimActive
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : 'border-white/15 text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    {autoSimActive ? <Square className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
                    {autoSimActive ? 'Stop Auto-Move' : 'Auto-Move Along Route'}
                  </button>

                  <button
                    type="button"
                    disabled={savingLocation}
                    onClick={() =>
                      void pushLocationUpdate(selectedOrder, {
                        riderName: riderName.trim() || user?.fullName || 'DTB Rider',
                        riderPhone: riderPhone.trim(),
                        riderStatus,
                        riderLat: activeRiderCoords?.lat ?? STORE_ORIGIN.lat,
                        riderLng: activeRiderCoords?.lng ?? STORE_ORIGIN.lng,
                        orderStatus:
                          riderStatus === 'Delivered'
                            ? 'Delivered'
                            : riderStatus === 'Out for Delivery' || riderStatus === 'Arriving Soon'
                            ? 'Out for Delivery'
                            : undefined,
                      })
                    }
                    className="w-full sm:w-auto px-3.5 py-2 rounded-lg bg-[#0088FF] text-white font-semibold hover:bg-[#0073DB] disabled:opacity-50 sm:ml-auto"
                  >
                    {savingLocation ? 'Saving...' : 'Save Dispatch Status'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
