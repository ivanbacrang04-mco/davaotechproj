import React, { Component, createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  BLUEPRINT_LIMITS,
  consumeGoogleRedirectResult,
  db,
  deriveEmailKey,
  handleFirestoreError,
  hasGoogleRedirectPending,
  markGoogleRedirectPending,
  OperationType,
  sanitizeBlueprintId,
  sanitizeBlueprintString,
  signInWithGoogle,
  signInWithGoogleRedirect,
  signOutFirebase,
  testConnection,
} from '../lib/firebase.ts';
import { deriveStaffDocKey, type AdminStaffVaultEntry } from '../lib/staffVault.ts';
import { getAdminVault, findAdminSelfSnapshot } from '../lib/adminVault.ts';
import {
  clearAdminFeaturedOverride,
  clearAdminProductDirty,
  clearAdminProductDirtyBatch,
  clearAdminStockOverride,
  clearLocalStockOverride,
  deriveProductDocId,
  getAdminCatalogVault,
  markSettingsPendingCloudSync,
  normalizeWebUrlClient,
  type AdminCatalogVaultEntry,
} from '../lib/storeVault.ts';
import { broadcastLiveSync } from '../lib/liveBroadcast.ts';
import type { Product } from '../shared/types.ts';

export function isRecognizedAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  if (clean === 'ivanbacrang04@gmail.com' || clean === 'bacrangwendelivan@gmail.com') return true;
  const vault = getAdminVault();
  if (vault && vault.email.toLowerCase() === clean) return true;
  if (findAdminSelfSnapshot(clean)) return true;
  return false;
}

export interface CloudWishlistItem {
  id: string;
  uid: string;
  productId: string;
  productName: string;
  sku: string;
  priceCentavos: number;
  imageUrl: string;
}

export interface CloudSavedAddress {
  id: string;
  uid: string;
  label: string;
  recipientName: string;
  phone: string;
  streetAddress: string;
  city: string;
  province: string;
  postalCode: string;
  isDefault: boolean;
}

export interface CloudSupportInquiry {
  id: string;
  authorId: string;
  authorName: string;
  authorEmail: string;
  inquiryType: 'General' | 'Order Support' | 'Warranty & RMA' | 'Trade-In / Sell Laptop';
  subject: string;
  message: string;
  status: 'Open' | 'In Progress' | 'Resolved';
}

export interface CloudStaffAccount {
  id: string;
  staffKey: string;
  fullName: string;
  username: string;
  email: string;
  role: 'Staff' | 'Sales Staff' | 'Inventory Staff' | 'Payment Staff';
  status: 'active' | 'suspended';
  credentialToken: string;
}

export interface CloudAdminAccount {
  uid: string;
  email: string;
  fullName: string;
  username: string;
  role: 'Admin';
  credentialToken: string;
}

export interface CloudStoreContact {
  settingId: string;
  storeName: string;
  storeTagline: string;
  storeEmail: string;
  storePhone: string;
  storeAddress: string;
  facebookUrl: string;
  messengerUrl: string;
  shippingMode: 'free' | 'distance' | 'flat';
  shippingBaseFeeCentavos: number;
  shippingFlatFeeCentavos: number;
  freeShippingThresholdCentavos: number;
  paymongoMode: 'test' | 'live';
  gcashEnabled: boolean;
  gcashMode: 'direct_qr' | 'paymongo';
  gcashAccountName: string;
  gcashAccountNumber: string;
  gcashQrUrl: string;
  gcashInstructions: string;
  bpiEnabled: boolean;
  bpiAccountName: string;
  bpiAccountNumber: string;
  bpiQrUrl: string;
  bpiInstructions: string;
  codEnabled: boolean;
  cashPaymentEnabled: boolean;
}

export interface CloudCatalogProduct {
  id: string;
  productId: string;
  sku: string;
  name: string;
  slug: string;
  brandId: number;
  brandName: string;
  categoryId: number;
  categoryIdsCsv: string;
  categoryName: string;
  model: string;
  description: string;
  warrantyInfo: string;
  priceCentavos: number;
  salePriceCentavos: number;
  stockQty: number;
  status: 'Active' | 'Inactive' | 'Out of Stock';
  isFeatured: boolean;
  primaryImageUrl: string;
  updatedAtMs: number;
}

export type CloudCatalogInput = Product | AdminCatalogVaultEntry | Record<string, unknown>;

export interface CloudOrderItem {
  id?: number;
  product_id?: number;
  product_name: string;
  sku: string;
  quantity: number;
  unit_price_centavos: number;
  line_total_centavos: number;
}

export interface CloudOrderRecord {
  orderNumber: string;
  customerUid: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingAddress: string;
  city: string;
  province: string;
  postalCode: string;
  landmarkLabel: string;
  orderNotes: string;
  itemsSummary: string;
  itemsJson: string;
  subtotalCentavos: number;
  discountCentavos: number;
  shippingFeeCentavos: number;
  totalCentavos: number;
  orderStatus: string;
  paymentStatus: string;
  paymentMethod: string;
  shippingMethod: string;
  carrier: string;
  trackingNumber: string;
  estimatedDelivery: string;
  customerLat: number;
  customerLng: number;
  hasCustomerCoords: boolean;
  riderLat: number;
  riderLng: number;
  riderHeading: number;
  hasRiderCoords: boolean;
  riderName: string;
  riderPhone: string;
  riderEmail: string;
  riderStatus: string;
  riderUpdatedAt: string;
  createdAtIso: string;
}

export interface CloudOrderTrackingRecord {
  orderNumber: string;
  customerUid: string;
  customerFirstName: string;
  cityProvinceLabel: string;
  landmarkLabel: string;
  itemsSummary: string;
  itemsJson: string;
  subtotalCentavos: number;
  discountCentavos: number;
  shippingFeeCentavos: number;
  totalCentavos: number;
  orderStatus: string;
  paymentStatus: string;
  paymentMethod: string;
  shippingMethod: string;
  carrier: string;
  trackingNumber: string;
  estimatedDelivery: string;
  customerLat: number;
  customerLng: number;
  hasCustomerCoords: boolean;
  riderLat: number;
  riderLng: number;
  riderHeading: number;
  hasRiderCoords: boolean;
  riderName: string;
  riderPhone: string;
  riderStatus: string;
  riderUpdatedAt: string;
  createdAtIso: string;
}

export interface CloudCategoryItem {
  categoryId: string;
  numericId: number;
  parentGroup: string;
  name: string;
  slug: string;
  productCount: number;
}

export interface CloudBrandItem {
  brandId: string;
  numericId: number;
  name: string;
  slug: string;
  country: string;
}

export interface CloudPaymentRecord {
  paymentId: string;
  orderNumber: string;
  transactionRef: string;
  customerUid: string;
  customerName: string;
  customerEmail: string;
  paymentMethod: string;
  provider: string;
  checkoutSessionId: string;
  amountCentavos: number;
  status: string;
  isSimulated: boolean;
  rawMetadataJson: string;
  createdAtIso: string;
}

export interface CloudInventoryLogRecord {
  logId: string;
  productId: string;
  productName: string;
  sku: string;
  changeType: 'Restock' | 'Sale' | 'Adjustment' | 'Return' | 'Damaged' | 'Reserve';
  quantityChange: number;
  previousStock: number;
  newStock: number;
  reason: string;
  actorName: string;
  actorEmail: string;
  createdAtIso: string;
}

export interface CloudOrderUpdateInput {
  orderStatus?: string;
  paymentStatus?: string;
  carrier?: string;
  trackingNumber?: string;
  estimatedDelivery?: string;
  customerLat?: number | null;
  customerLng?: number | null;
  landmarkLabel?: string;
  riderLat?: number | null;
  riderLng?: number | null;
  riderHeading?: number | null;
  riderName?: string;
  riderPhone?: string;
  riderEmail?: string;
  riderStatus?: string;
  riderUpdatedAt?: string;
  fallbackOrder?: Record<string, unknown>;
}

interface FirebaseContextValue {
  firebaseUser: User | null;
  authReady: boolean;
  firestoreConnected: boolean | null;
  isBootstrapAdmin: boolean;
  isActiveCloudStaff: boolean;
  cloudWishlist: CloudWishlistItem[];
  cloudAddresses: CloudSavedAddress[];
  cloudInquiries: CloudSupportInquiry[];
  loginWithGoogle: () => Promise<User>;
  loginWithGoogleRedirect: () => Promise<void>;
  logoutGoogle: () => Promise<void>;
  toggleCloudWishlist: (product: Product) => Promise<boolean>;
  saveCloudAddress: (input: {
    label: string;
    recipientName: string;
    phone: string;
    streetAddress: string;
    city: string;
    province: string;
    postalCode: string;
    isDefault?: boolean;
  }) => Promise<void>;
  removeCloudAddress: (addressId: string) => Promise<void>;
  submitCloudInquiry: (input: {
    inquiryType: 'General' | 'Order Support' | 'Warranty & RMA' | 'Trade-In / Sell Laptop';
    subject: string;
    message: string;
  }) => Promise<void>;
  cloudCatalog: CloudCatalogProduct[];
  cloudCatalogLoaded: boolean;
  syncProductsToCloudCatalog: (products: CloudCatalogInput[]) => Promise<number>;
  syncSingleProductToCloudCatalog: (product: CloudCatalogInput) => Promise<boolean>;
  deleteProductsFromCloudCatalog: (productIds: string[]) => Promise<void>;
  resetCloudStoreData: (options?: {
    includeStaff?: boolean;
    resetSettings?: boolean;
    userOverride?: User;
  }) => Promise<{ deletedCount: number; skippedImmutable: boolean }>;
  deductCatalogStockOnCheckout: (
    items: Array<{ productId: string | number; sku?: string; quantity: number }>,
    userOverride?: User
  ) => Promise<{ deductedSkus: string[] }>;
  cloudStaffAccounts: CloudStaffAccount[];
  syncStaffAccountsToCloud: (records: AdminStaffVaultEntry[]) => Promise<number>;
  deleteStaffAccountsFromCloud: (staffKeys: string[]) => Promise<void>;
  fetchStaffAccountFromCloudByEmail: (email: string, userOverride?: User) => Promise<CloudStaffAccount | null>;
  syncOwnStaffAccountToCloud: (
    input: {
      fullName?: string | null;
      username?: string | null;
      email?: string | null;
      role?: string | null;
      status?: string | null;
      staffSnapshot?: string | null;
    },
    userOverride?: User
  ) => Promise<boolean>;
  fetchAdminAccountFromCloud: (userOverride?: User) => Promise<CloudAdminAccount | null>;
  syncAdminAccountToCloud: (
    input: {
      fullName?: string | null;
      username?: string | null;
      email?: string | null;
      adminSnapshot?: string | null;
    },
    userOverride?: User
  ) => Promise<boolean>;
  deleteAdminAccountFromCloud: (userOverride?: User) => Promise<boolean>;
  cloudStoreContact: CloudStoreContact | null;
  syncStoreContactToCloud: (input: Record<string, unknown>) => Promise<boolean>;
  cloudOrders: CloudOrderRecord[];
  customerCloudOrders: CloudOrderRecord[];
  syncOrderToCloud: (rawOrder: Record<string, unknown>, userOverride?: User) => Promise<boolean>;
  reconcileOrdersToCloud: (ordersList: Record<string, unknown>[]) => Promise<number>;
  updateCloudOrderTracking: (orderNumber: string, updates: CloudOrderUpdateInput) => Promise<boolean>;
  subscribeCloudOrderTracking: (
    orderNumber: string,
    onUpdate: (tracking: CloudOrderTrackingRecord | null) => void
  ) => () => void;
  fetchCloudOrderTrackingOnce: (orderNumber: string) => Promise<CloudOrderTrackingRecord | null>;
  cloudCategories: CloudCategoryItem[];
  syncCategoriesToCloud: (
    categories: Array<{ id: number; parent_group: string; name: string; slug: string; product_count?: number }>
  ) => Promise<number>;
  deleteCategoryFromCloud: (categoryId: number | string) => Promise<void>;
  cloudBrands: CloudBrandItem[];
  syncBrandsToCloud: (
    brands: Array<{ id: number; name: string; slug: string; country?: string }>
  ) => Promise<number>;
  cloudPayments: CloudPaymentRecord[];
  customerCloudPayments: CloudPaymentRecord[];
  syncPaymentToCloud: (rawPayment: Record<string, unknown>, userOverride?: User) => Promise<boolean>;
  updateCloudPaymentStatus: (input: {
    paymentId?: string;
    orderNumber: string;
    status: 'Pending' | 'Paid' | 'Failed' | 'Cancelled' | 'Refunded' | 'Partially Refunded';
    rawMetadataJson?: string;
    alsoUpdateOrderStatus?: string;
  }) => Promise<boolean>;
  cloudInventoryLogs: CloudInventoryLogRecord[];
  adjustCatalogStockInCloud: (input: {
    productId: string | number;
    productName: string;
    sku: string;
    changeType: 'Restock' | 'Sale' | 'Adjustment' | 'Return' | 'Damaged' | 'Reserve';
    quantityChange: number;
    previousStock: number;
    newStock: number;
    reason: string;
    actorName?: string;
    actorEmail?: string;
    fallbackProduct?: CloudCatalogInput;
  }) => Promise<boolean>;
  cloudOperatorInquiries: CloudSupportInquiry[];
  updateCloudInquiryStatus: (
    inquiryId: string,
    status: 'Open' | 'In Progress' | 'Resolved'
  ) => Promise<boolean>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class FirebaseErrorBoundary extends Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected Firebase synchronization error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; path?: string };
        if (parsed.error) {
          friendly = `Cloud sync permission or connectivity notice (${parsed.path || 'firestore'}): ${parsed.error}`;
        }
      } catch {
        // non-JSON error message
      }
      return (
        <div className="min-h-screen bg-[#090B0F] text-[#F4F6FA] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#12161E] border border-red-500/35 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-white">
              Cloud Sync Recovery
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed break-words">{friendly}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.reload();
              }}
              className="px-4 py-2 rounded-lg bg-[#0088FF] text-white text-xs font-semibold hover:bg-[#0073DB]"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [firestoreConnected, setFirestoreConnected] = useState<boolean | null>(null);
  const [cloudWishlist, setCloudWishlist] = useState<CloudWishlistItem[]>([]);
  const [cloudAddresses, setCloudAddresses] = useState<CloudSavedAddress[]>([]);
  const [cloudInquiries, setCloudInquiries] = useState<CloudSupportInquiry[]>([]);
  const [cloudStaffAccounts, setCloudStaffAccounts] = useState<CloudStaffAccount[]>([]);
  const [cloudStoreContact, setCloudStoreContact] = useState<CloudStoreContact | null>(null);
  const [cloudCatalog, setCloudCatalog] = useState<CloudCatalogProduct[]>([]);
  const [cloudCatalogLoaded, setCloudCatalogLoaded] = useState(false);
  const [cloudCategories, setCloudCategories] = useState<CloudCategoryItem[]>([]);
  const [cloudBrands, setCloudBrands] = useState<CloudBrandItem[]>([]);
  const [cloudOrders, setCloudOrders] = useState<CloudOrderRecord[]>([]);
  const [customerCloudOrders, setCustomerCloudOrders] = useState<CloudOrderRecord[]>([]);
  const [cloudPayments, setCloudPayments] = useState<CloudPaymentRecord[]>([]);
  const [customerCloudPayments, setCustomerCloudPayments] = useState<CloudPaymentRecord[]>([]);
  const [cloudInventoryLogs, setCloudInventoryLogs] = useState<CloudInventoryLogRecord[]>([]);
  const [cloudOperatorInquiries, setCloudOperatorInquiries] = useState<CloudSupportInquiry[]>([]);
  const [isActiveCloudStaff, setIsActiveCloudStaff] = useState(false);
  const [hasAdminCloudDoc, setHasAdminCloudDoc] = useState(false);

  useEffect(() => {
    void testConnection().then(setFirestoreConnected);
  }, []);

  useEffect(() => {
    const ref = doc(db, 'storeSettings', 'public');
    const unsub = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) {
          setCloudStoreContact(null);
          return;
        }
        const data = snap.data() as Record<string, unknown>;
        setCloudStoreContact({
          settingId: 'public',
          storeName: String(data.storeName || ''),
          storeTagline: String(data.storeTagline || ''),
          storeEmail: String(data.storeEmail || ''),
          storePhone: String(data.storePhone || ''),
          storeAddress: String(data.storeAddress || ''),
          facebookUrl: String(data.facebookUrl || ''),
          messengerUrl: String(data.messengerUrl || ''),
          shippingMode:
            data.shippingMode === 'flat'
              ? 'flat'
              : data.shippingMode === 'distance'
              ? 'distance'
              : 'free',
          shippingBaseFeeCentavos: Math.max(0, Math.round(Number(data.shippingBaseFeeCentavos ?? 0) || 0)),
          shippingFlatFeeCentavos: Math.max(0, Math.round(Number(data.shippingFlatFeeCentavos ?? 0) || 0)),
          freeShippingThresholdCentavos: Math.max(0, Math.round(Number(data.freeShippingThresholdCentavos ?? 0) || 0)),
          paymongoMode: data.paymongoMode === 'live' ? 'live' : 'test',
          gcashEnabled: data.gcashEnabled !== false,
          gcashMode: data.gcashMode === 'paymongo' ? 'paymongo' : 'direct_qr',
          gcashAccountName: String(data.gcashAccountName || ''),
          gcashAccountNumber: String(data.gcashAccountNumber || ''),
          gcashQrUrl: String(data.gcashQrUrl || ''),
          gcashInstructions: String(data.gcashInstructions || ''),
          bpiEnabled: data.bpiEnabled !== false,
          bpiAccountName: String(data.bpiAccountName || ''),
          bpiAccountNumber: String(data.bpiAccountNumber || ''),
          bpiQrUrl: String(data.bpiQrUrl || ''),
          bpiInstructions: String(data.bpiInstructions || ''),
          codEnabled: data.codEnabled !== false,
          cashPaymentEnabled: data.cashPaymentEnabled !== false,
        });
      },
      (error) => {
        console.warn('Store settings cloud listener warning:', error);
      }
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    const isOperator = Boolean(
      firebaseUser?.emailVerified &&
        (isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc || isActiveCloudStaff)
    );
    const catalogQuery = isOperator
      ? query(collection(db, 'storeCatalog'), limit(200))
      : query(collection(db, 'storeCatalog'), where('status', 'in', ['Active', 'Out of Stock']), limit(200));

    setCloudCatalogLoaded(false);
    const unsub = onSnapshot(
      catalogQuery,
      (snap) => {
        setCloudCatalogLoaded(true);
        setCloudCatalog(
          snap.docs.map((d) => {
            const raw = d.data() as Record<string, unknown>;
            const statusRaw = String(raw.status || 'Active');
            const status: CloudCatalogProduct['status'] =
              statusRaw === 'Inactive' || statusRaw === 'Out of Stock' ? statusRaw : 'Active';
            return {
              id: d.id,
              productId: String(raw.productId || d.id),
              sku: String(raw.sku || ''),
              name: String(raw.name || ''),
              slug: String(raw.slug || ''),
              brandId: Math.max(1, Math.round(Number(raw.brandId ?? 1) || 1)),
              brandName: String(raw.brandName || 'Davao Tech Bargain'),
              categoryId: Math.max(1, Math.round(Number(raw.categoryId ?? 1) || 1)),
              categoryIdsCsv: String(raw.categoryIdsCsv || String(raw.categoryId || '1')),
              categoryName: String(raw.categoryName || 'Laptops'),
              model: String(raw.model || ''),
              description: String(raw.description || ''),
              warrantyInfo: String(raw.warrantyInfo || ''),
              priceCentavos: Math.max(0, Math.round(Number(raw.priceCentavos ?? 0) || 0)),
              salePriceCentavos: Math.max(0, Math.round(Number(raw.salePriceCentavos ?? 0) || 0)),
              stockQty: Math.max(0, Math.round(Number(raw.stockQty ?? 0) || 0)),
              status,
              isFeatured: Boolean(raw.isFeatured),
              primaryImageUrl: String(raw.primaryImageUrl || ''),
              updatedAtMs:
                typeof (raw.updatedAt as { toMillis?: () => number } | undefined)?.toMillis === 'function'
                  ? (raw.updatedAt as { toMillis: () => number }).toMillis()
                  : 0,
            };
          })
        );
      },
      (error) => {
        console.warn('Store catalog cloud listener warning:', error);
      }
    );
    return () => unsub();
  }, [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff]);

  useEffect(() => {
    const unsubCats = onSnapshot(
      query(collection(db, 'storeCategories'), limit(100)),
      (snap) => {
        setCloudCategories(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                categoryId: String(raw.categoryId || d.id),
                numericId: Math.max(1, Math.round(Number(raw.numericId ?? d.id) || 1)),
                parentGroup: String(raw.parentGroup || 'COMPONENTS'),
                name: String(raw.name || ''),
                slug: String(raw.slug || ''),
                productCount: Math.max(0, Math.round(Number(raw.productCount ?? 0) || 0)),
              };
            })
            .sort((a, b) => a.numericId - b.numericId)
        );
      },
      () => {}
    );
    const unsubBrands = onSnapshot(
      query(collection(db, 'storeBrands'), limit(60)),
      (snap) => {
        setCloudBrands(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                brandId: String(raw.brandId || d.id),
                numericId: Math.max(1, Math.round(Number(raw.numericId ?? d.id) || 1)),
                name: String(raw.name || ''),
                slug: String(raw.slug || ''),
                country: String(raw.country || ''),
              };
            })
            .sort((a, b) => a.numericId - b.numericId)
        );
      },
      () => {}
    );
    return () => {
      unsubCats();
      unsubBrands();
    };
  }, []);

  const ensureProfileDocuments = useCallback(async (u: User) => {
    if (!u.emailVerified || !u.email) return;
    const uid = sanitizeBlueprintId(u.uid, BLUEPRINT_LIMITS.uidMax);
    const publicPath = `users/${uid}/profile/public`;
    const privatePath = `users/${uid}/private/info`;

    const displayName =
      sanitizeBlueprintString(u.displayName || u.email.split('@')[0] || 'Customer', BLUEPRINT_LIMITS.displayNameMax) ||
      'Customer';
    const photoUrl = sanitizeBlueprintString(u.photoURL || '', BLUEPRINT_LIMITS.photoUrlMax);
    const email = sanitizeBlueprintString(u.email, BLUEPRINT_LIMITS.emailMax);
    const phone = sanitizeBlueprintString(u.phoneNumber || '', BLUEPRINT_LIMITS.phoneMax);

    try {
      const pubRef = doc(db, 'users', uid, 'profile', 'public');
      const pubSnap = await getDoc(pubRef);
      if (pubSnap.exists()) {
        await updateDoc(pubRef, {
          displayName,
          photoUrl,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(pubRef, {
          uid,
          displayName,
          photoUrl,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, publicPath);
    }

    try {
      const privRef = doc(db, 'users', uid, 'private', 'info');
      const privSnap = await getDoc(privRef);
      if (privSnap.exists()) {
        await updateDoc(privRef, {
          email,
          phone,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(privRef, {
          uid,
          email,
          phone,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }

    if (isRecognizedAdminEmail(u.email)) {
      try {
        const adminRef = doc(db, 'admins', uid);
        const adminSnap = await getDoc(adminRef);
        const defaultName =
          sanitizeBlueprintString(u.displayName || 'Store Owner', BLUEPRINT_LIMITS.fullNameMax);
        const safeName = defaultName.length >= 2 ? defaultName : 'Store Owner';
        const defaultUsername =
          sanitizeBlueprintString(
            (u.email.split('@')[0] || 'admin').toLowerCase().replace(/[^a-z0-9._-]/g, ''),
            BLUEPRINT_LIMITS.usernameMax
          ) || 'admin';
        if (adminSnap.exists()) {
          const existingAdmin = adminSnap.data() as Record<string, unknown>;
          if (!existingAdmin.updatedAt || typeof existingAdmin.credentialToken !== 'string') {
            await setDoc(adminRef, {
              uid,
              email,
              fullName:
                typeof existingAdmin.fullName === 'string' && existingAdmin.fullName.length >= 2
                  ? sanitizeBlueprintString(existingAdmin.fullName, BLUEPRINT_LIMITS.fullNameMax)
                  : safeName,
              username:
                typeof existingAdmin.username === 'string' && existingAdmin.username.length >= 1
                  ? sanitizeBlueprintString(existingAdmin.username, BLUEPRINT_LIMITS.usernameMax)
                  : defaultUsername,
              role: 'Admin',
              credentialToken:
                typeof existingAdmin.credentialToken === 'string'
                  ? sanitizeBlueprintString(existingAdmin.credentialToken, BLUEPRINT_LIMITS.credentialTokenMax)
                  : '',
              createdAt: existingAdmin.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } else {
          await setDoc(adminRef, {
            uid,
            email,
            fullName: safeName,
            username: defaultUsername,
            role: 'Admin',
            credentialToken: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // ignore if caller is not bootstrap admin
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    void consumeGoogleRedirectResult().then((redirectUser) => {
      if (!active) return;
      const hadRedirectPending = hasGoogleRedirectPending();
      markGoogleRedirectPending(false);
      if (!redirectUser) return;
      setFirebaseUser(redirectUser);
      setAuthReady(true);
      if (redirectUser.emailVerified) {
        void ensureProfileDocuments(redirectUser).catch(() => {});
        const uid = sanitizeBlueprintId(redirectUser.uid, BLUEPRINT_LIMITS.uidMax);
        void getDoc(doc(db, 'admins', uid))
          .then((snap) => {
            if (active) setHasAdminCloudDoc(snap.exists());
          })
          .catch(() => {});
        if (hadRedirectPending && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('dtb:google-cloud-connected', {
              detail: { email: redirectUser.email || '' },
            })
          );
        }
      }
    });

    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
      if (u && u.emailVerified) {
        void ensureProfileDocuments(u).catch(() => {});
        const uid = sanitizeBlueprintId(u.uid, BLUEPRINT_LIMITS.uidMax);
        void getDoc(doc(db, 'admins', uid))
          .then((snap) => {
            setHasAdminCloudDoc(snap.exists());
          })
          .catch(() => {
            setHasAdminCloudDoc(false);
          });
      } else {
        setHasAdminCloudDoc(false);
        setCloudWishlist([]);
        setCloudAddresses([]);
        setCloudInquiries([]);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [ensureProfileDocuments]);

  useEffect(() => {
    if (!authReady || !firebaseUser || !firebaseUser.emailVerified) {
      setCloudWishlist([]);
      setCloudAddresses([]);
      setCloudInquiries([]);
      setCloudStaffAccounts([]);
      return;
    }

    const uid = firebaseUser.uid;
    const isVerifiedBootstrap = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc;

    const unsubWishlist = onSnapshot(
      query(collection(db, 'users', uid, 'wishlist'), where('uid', '==', uid), limit(100)),
      (snap) => {
        setCloudWishlist(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudWishlistItem, 'id'>),
          }))
        );
      },
      (error) => {
        console.warn('Cloud wishlist listener warning:', error);
        setCloudWishlist([]);
      }
    );

    const unsubAddresses = onSnapshot(
      query(collection(db, 'users', uid, 'addresses'), where('uid', '==', uid), limit(100)),
      (snap) => {
        setCloudAddresses(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudSavedAddress, 'id'>),
          }))
        );
      },
      (error) => {
        console.warn('Cloud addresses listener warning:', error);
        setCloudAddresses([]);
      }
    );

    const unsubInquiries = onSnapshot(
      query(collection(db, 'inquiries'), where('authorId', '==', uid), limit(100)),
      (snap) => {
        setCloudInquiries(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudSupportInquiry, 'id'>),
          }))
        );
      },
      (error) => {
        console.warn('Cloud inquiries listener warning:', error);
        setCloudInquiries([]);
      }
    );

    const unsubCustOrders = onSnapshot(
      query(collection(db, 'orders'), where('customerUid', '==', uid), limit(50)),
      (snap) => {
        setCustomerCloudOrders(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                orderNumber: String(raw.orderNumber || d.id),
                customerUid: String(raw.customerUid || ''),
                customerName: String(raw.customerName || 'Customer'),
                customerEmail: String(raw.customerEmail || ''),
                customerPhone: String(raw.customerPhone || ''),
                shippingAddress: String(raw.shippingAddress || ''),
                city: String(raw.city || ''),
                province: String(raw.province || ''),
                postalCode: String(raw.postalCode || ''),
                landmarkLabel: String(raw.landmarkLabel || ''),
                orderNotes: String(raw.orderNotes || ''),
                itemsSummary: String(raw.itemsSummary || 'Hardware Order'),
                itemsJson: String(raw.itemsJson || '[]'),
                subtotalCentavos: Math.max(0, Math.round(Number(raw.subtotalCentavos ?? 0) || 0)),
                discountCentavos: Math.max(0, Math.round(Number(raw.discountCentavos ?? 0) || 0)),
                shippingFeeCentavos: Math.max(0, Math.round(Number(raw.shippingFeeCentavos ?? 0) || 0)),
                totalCentavos: Math.max(0, Math.round(Number(raw.totalCentavos ?? 0) || 0)),
                orderStatus: String(raw.orderStatus || 'Processing'),
                paymentStatus: String(raw.paymentStatus || 'Pending'),
                paymentMethod: String(raw.paymentMethod || 'Direct'),
                shippingMethod: String(raw.shippingMethod || 'Door-to-Door Delivery'),
                carrier: String(raw.carrier || ''),
                trackingNumber: String(raw.trackingNumber || ''),
                estimatedDelivery: String(raw.estimatedDelivery || ''),
                customerLat: Number(raw.customerLat ?? 0) || 0,
                customerLng: Number(raw.customerLng ?? 0) || 0,
                hasCustomerCoords: Boolean(raw.hasCustomerCoords),
                riderLat: Number(raw.riderLat ?? 0) || 0,
                riderLng: Number(raw.riderLng ?? 0) || 0,
                riderHeading: Number(raw.riderHeading ?? 0) || 0,
                hasRiderCoords: Boolean(raw.hasRiderCoords),
                riderName: String(raw.riderName || ''),
                riderPhone: String(raw.riderPhone || ''),
                riderEmail: String(raw.riderEmail || ''),
                riderStatus: String(raw.riderStatus || ''),
                riderUpdatedAt: String(raw.riderUpdatedAt || ''),
                createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
              };
            })
            .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        );
      },
      () => {}
    );

    const unsubCustPayments = onSnapshot(
      query(collection(db, 'payments'), where('customerUid', '==', uid), limit(50)),
      (snap) => {
        setCustomerCloudPayments(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                paymentId: String(raw.paymentId || d.id),
                orderNumber: String(raw.orderNumber || ''),
                transactionRef: String(raw.transactionRef || d.id),
                customerUid: String(raw.customerUid || ''),
                customerName: String(raw.customerName || 'Customer'),
                customerEmail: String(raw.customerEmail || ''),
                paymentMethod: String(raw.paymentMethod || 'Direct'),
                provider: String(raw.provider || ''),
                checkoutSessionId: String(raw.checkoutSessionId || ''),
                amountCentavos: Math.max(0, Math.round(Number(raw.amountCentavos ?? 0) || 0)),
                status: String(raw.status || 'Pending'),
                isSimulated: Boolean(raw.isSimulated),
                rawMetadataJson: String(raw.rawMetadataJson || '{}'),
                createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
              };
            })
            .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        );
      },
      () => {}
    );

    let unsubStaff: (() => void) | null = null;
    if (isVerifiedBootstrap) {
      unsubStaff = onSnapshot(
        query(collection(db, 'staffAccounts'), limit(100)),
        (snap) => {
          setCloudStaffAccounts(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CloudStaffAccount, 'id'>),
            }))
          );
        },
        (error) => {
          console.warn('Cloud staffAccounts listener warning:', error);
          setCloudStaffAccounts([]);
        }
      );
    } else {
      setCloudStaffAccounts([]);
    }

    let unsubStaffDir: (() => void) | null = null;
    const callerEmail = (firebaseUser.email || '').trim().toLowerCase();
    const callerEmailKey = callerEmail ? deriveEmailKey(callerEmail) : '';
    if (!isVerifiedBootstrap && callerEmailKey) {
      unsubStaffDir = onSnapshot(
        doc(db, 'staffDirectory', callerEmailKey),
        (snap) => {
          const data = snap.exists() ? (snap.data() as { status?: string }) : null;
          setIsActiveCloudStaff(Boolean(data && data.status === 'active'));
        },
        () => {
          setIsActiveCloudStaff(false);
        }
      );
    } else {
      setIsActiveCloudStaff(false);
    }

    return () => {
      unsubWishlist();
      unsubAddresses();
      unsubInquiries();
      unsubCustOrders();
      unsubCustPayments();
      if (unsubStaff) unsubStaff();
      if (unsubStaffDir) unsubStaffDir();
    };
  }, [authReady, firebaseUser, hasAdminCloudDoc]);

  useEffect(() => {
    if (!authReady || !firebaseUser || !firebaseUser.emailVerified) {
      setCloudOrders([]);
      setCloudPayments([]);
      setCloudInventoryLogs([]);
      setCloudOperatorInquiries([]);
      return;
    }
    const isAdminUser = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc;
    if (!isAdminUser && !isActiveCloudStaff) {
      setCloudOrders([]);
      setCloudPayments([]);
      setCloudInventoryLogs([]);
      setCloudOperatorInquiries([]);
      return;
    }
    const ordersQ = query(collection(db, 'orders'), limit(120));
    const unsubOrders = onSnapshot(
      ordersQ,
      (snap) => {
        const list: CloudOrderRecord[] = snap.docs
          .map((d) => {
            const raw = d.data() as Record<string, unknown>;
            return {
              orderNumber: String(raw.orderNumber || d.id),
              customerUid: String(raw.customerUid || ''),
              customerName: String(raw.customerName || 'Customer'),
              customerEmail: String(raw.customerEmail || ''),
              customerPhone: String(raw.customerPhone || ''),
              shippingAddress: String(raw.shippingAddress || ''),
              city: String(raw.city || ''),
              province: String(raw.province || ''),
              postalCode: String(raw.postalCode || ''),
              landmarkLabel: String(raw.landmarkLabel || ''),
              orderNotes: String(raw.orderNotes || ''),
              itemsSummary: String(raw.itemsSummary || 'Hardware Order'),
              itemsJson: String(raw.itemsJson || '[]'),
              subtotalCentavos: Math.max(0, Math.round(Number(raw.subtotalCentavos ?? 0) || 0)),
              discountCentavos: Math.max(0, Math.round(Number(raw.discountCentavos ?? 0) || 0)),
              shippingFeeCentavos: Math.max(0, Math.round(Number(raw.shippingFeeCentavos ?? 0) || 0)),
              totalCentavos: Math.max(0, Math.round(Number(raw.totalCentavos ?? 0) || 0)),
              orderStatus: String(raw.orderStatus || 'Processing'),
              paymentStatus: String(raw.paymentStatus || 'Pending'),
              paymentMethod: String(raw.paymentMethod || 'Direct'),
              shippingMethod: String(raw.shippingMethod || 'Door-to-Door Delivery'),
              carrier: String(raw.carrier || ''),
              trackingNumber: String(raw.trackingNumber || ''),
              estimatedDelivery: String(raw.estimatedDelivery || ''),
              customerLat: Number(raw.customerLat ?? 0) || 0,
              customerLng: Number(raw.customerLng ?? 0) || 0,
              hasCustomerCoords: Boolean(raw.hasCustomerCoords),
              riderLat: Number(raw.riderLat ?? 0) || 0,
              riderLng: Number(raw.riderLng ?? 0) || 0,
              riderHeading: Number(raw.riderHeading ?? 0) || 0,
              hasRiderCoords: Boolean(raw.hasRiderCoords),
              riderName: String(raw.riderName || ''),
              riderPhone: String(raw.riderPhone || ''),
              riderEmail: String(raw.riderEmail || ''),
              riderStatus: String(raw.riderStatus || ''),
              riderUpdatedAt: String(raw.riderUpdatedAt || ''),
              createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
            };
          })
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
        setCloudOrders(list);
      },
      (error) => {
        console.warn('Cloud orders listener warning:', error);
      }
    );

    const unsubPayments = onSnapshot(
      query(collection(db, 'payments'), limit(120)),
      (snap) => {
        setCloudPayments(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              return {
                paymentId: String(raw.paymentId || d.id),
                orderNumber: String(raw.orderNumber || ''),
                transactionRef: String(raw.transactionRef || d.id),
                customerUid: String(raw.customerUid || ''),
                customerName: String(raw.customerName || 'Customer'),
                customerEmail: String(raw.customerEmail || ''),
                paymentMethod: String(raw.paymentMethod || 'Direct'),
                provider: String(raw.provider || ''),
                checkoutSessionId: String(raw.checkoutSessionId || ''),
                amountCentavos: Math.max(0, Math.round(Number(raw.amountCentavos ?? 0) || 0)),
                status: String(raw.status || 'Pending'),
                isSimulated: Boolean(raw.isSimulated),
                rawMetadataJson: String(raw.rawMetadataJson || '{}'),
                createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
              };
            })
            .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        );
      },
      () => {}
    );

    const unsubInvLogs = onSnapshot(
      query(collection(db, 'inventoryLogs'), limit(100)),
      (snap) => {
        setCloudInventoryLogs(
          snap.docs
            .map((d) => {
              const raw = d.data() as Record<string, unknown>;
              const ct = String(raw.changeType || 'Adjustment');
              const changeType: CloudInventoryLogRecord['changeType'] =
                ct === 'Restock' || ct === 'Sale' || ct === 'Return' || ct === 'Damaged' || ct === 'Reserve'
                  ? ct
                  : 'Adjustment';
              return {
                logId: String(raw.logId || d.id),
                productId: String(raw.productId || ''),
                productName: String(raw.productName || 'Hardware Item'),
                sku: String(raw.sku || ''),
                changeType,
                quantityChange: Math.round(Number(raw.quantityChange ?? 0) || 0),
                previousStock: Math.max(0, Math.round(Number(raw.previousStock ?? 0) || 0)),
                newStock: Math.max(0, Math.round(Number(raw.newStock ?? 0) || 0)),
                reason: String(raw.reason || ''),
                actorName: String(raw.actorName || 'Store Operator'),
                actorEmail: String(raw.actorEmail || ''),
                createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
              };
            })
            .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
        );
      },
      () => {}
    );

    const unsubOpInquiries = onSnapshot(
      query(collection(db, 'inquiries'), limit(100)),
      (snap) => {
        setCloudOperatorInquiries(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudSupportInquiry, 'id'>),
          }))
        );
      },
      () => {}
    );

    return () => {
      unsubOrders();
      unsubPayments();
      unsubInvLogs();
      unsubOpInquiries();
    };
  }, [authReady, firebaseUser, hasAdminCloudDoc, isActiveCloudStaff]);

  const loginWithGoogle = useCallback(async () => {
    const u = await signInWithGoogle();
    if (u.emailVerified) {
      await ensureProfileDocuments(u);
    }
    return u;
  }, [ensureProfileDocuments]);

  const loginWithGoogleRedirect = useCallback(async () => {
    await signInWithGoogleRedirect();
  }, []);

  const logoutGoogle = useCallback(async () => {
    await signOutFirebase();
  }, []);

  const toggleCloudWishlist = useCallback(
    async (product: Product): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified) {
        throw new Error('Sign in with Google to save items to your cloud wishlist.');
      }
      const uid = firebaseUser.uid;
      const productId = sanitizeBlueprintId(String(product.id), BLUEPRINT_LIMITS.productIdMax);
      const docPath = `users/${uid}/wishlist/${productId}`;
      const ref = doc(db, 'users', uid, 'wishlist', productId);

      try {
        const snap = await getDoc(ref);
        if (snap.exists()) {
          await deleteDoc(ref);
          return false;
        }
        await setDoc(ref, {
          uid,
          productId,
          productName:
            sanitizeBlueprintString(product.name, BLUEPRINT_LIMITS.productNameMax) || 'Hardware Item',
          sku: sanitizeBlueprintString(product.sku, BLUEPRINT_LIMITS.skuMax) || `SKU-${productId}`,
          priceCentavos: Math.max(0, Math.round(product.sale_price_centavos ?? product.price_centavos)),
          imageUrl: sanitizeBlueprintString(product.images[0]?.image_url || '', BLUEPRINT_LIMITS.photoUrlMax),
          createdAt: serverTimestamp(),
        });
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser]
  );

  const saveCloudAddress = useCallback(
    async (input: {
      label: string;
      recipientName: string;
      phone: string;
      streetAddress: string;
      city: string;
      province: string;
      postalCode: string;
      isDefault?: boolean;
    }) => {
      if (!firebaseUser || !firebaseUser.emailVerified) {
        throw new Error('Sign in with Google to save cloud addresses.');
      }
      const uid = firebaseUser.uid;
      const addressId = sanitizeBlueprintId(`addr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 64);
      const docPath = `users/${uid}/addresses/${addressId}`;

      try {
        await setDoc(doc(db, 'users', uid, 'addresses', addressId), {
          uid,
          label: sanitizeBlueprintString(input.label || 'Home', BLUEPRINT_LIMITS.labelMax) || 'Home',
          recipientName: sanitizeBlueprintString(input.recipientName, BLUEPRINT_LIMITS.recipientNameMax),
          phone: sanitizeBlueprintString(input.phone, BLUEPRINT_LIMITS.phoneMax),
          streetAddress: sanitizeBlueprintString(input.streetAddress, BLUEPRINT_LIMITS.streetAddressMax),
          city: sanitizeBlueprintString(input.city, BLUEPRINT_LIMITS.cityMax),
          province: sanitizeBlueprintString(input.province, BLUEPRINT_LIMITS.provinceMax),
          postalCode: sanitizeBlueprintString(input.postalCode, BLUEPRINT_LIMITS.postalCodeMax),
          isDefault: Boolean(input.isDefault),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, docPath);
      }
    },
    [firebaseUser]
  );

  const removeCloudAddress = useCallback(
    async (addressId: string) => {
      if (!firebaseUser) return;
      const uid = firebaseUser.uid;
      const safeId = sanitizeBlueprintId(addressId, 64);
      const docPath = `users/${uid}/addresses/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', uid, 'addresses', safeId));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, docPath);
      }
    },
    [firebaseUser]
  );

  const submitCloudInquiry = useCallback(
    async (input: {
      inquiryType: 'General' | 'Order Support' | 'Warranty & RMA' | 'Trade-In / Sell Laptop';
      subject: string;
      message: string;
    }) => {
      if (!firebaseUser || !firebaseUser.emailVerified || !firebaseUser.email) {
        throw new Error('Sign in with Google to log inquiries in Firestore.');
      }
      const inquiryId = sanitizeBlueprintId(`inq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 64);
      const docPath = `inquiries/${inquiryId}`;

      try {
        await setDoc(doc(db, 'inquiries', inquiryId), {
          authorId: firebaseUser.uid,
          authorName:
            sanitizeBlueprintString(
              firebaseUser.displayName || firebaseUser.email.split('@')[0] || 'Customer',
              BLUEPRINT_LIMITS.displayNameMax
            ) || 'Customer',
          authorEmail: sanitizeBlueprintString(firebaseUser.email, BLUEPRINT_LIMITS.emailMax),
          inquiryType: input.inquiryType,
          subject: sanitizeBlueprintString(input.subject, BLUEPRINT_LIMITS.subjectMax),
          message: sanitizeBlueprintString(input.message, BLUEPRINT_LIMITS.messageMax),
          status: 'Open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, docPath);
      }
    },
    [firebaseUser]
  );

  const buildCatalogPayload = useCallback((rawItem: CloudCatalogInput) => {
    const item = rawItem as Record<string, unknown>;
    const rawProductId = String(item.id ?? item.productId ?? item.productKey ?? item.sku ?? 'item');
    const productId = sanitizeBlueprintId(deriveProductDocId(rawProductId), BLUEPRINT_LIMITS.productIdMax);
    const sku = sanitizeBlueprintString(String(item.sku || `SKU-${productId}`), BLUEPRINT_LIMITS.skuMax) || `SKU-${productId}`;
    const name = sanitizeBlueprintString(String(item.name || 'Hardware Item'), BLUEPRINT_LIMITS.productNameMax) || 'Hardware Item';
    const slug = sanitizeBlueprintString(
      String(item.slug || `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${productId}`),
      BLUEPRINT_LIMITS.productNameMax
    ) || `item-${productId}`;
    const brandId = Math.max(1, Math.round(Number(item.brand_id ?? item.brandId ?? 1) || 1));
    const brandName =
      sanitizeBlueprintString(String(item.brand_name ?? item.brandName ?? 'Davao Tech Bargain'), BLUEPRINT_LIMITS.brandMax) ||
      'Davao Tech Bargain';

    const catIdsRaw = Array.isArray(item.category_ids)
      ? item.category_ids
      : Array.isArray(item.categoryIds)
      ? item.categoryIds
      : [Number(item.category_id ?? item.categoryId ?? 1)];
    const catNums = catIdsRaw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const categoryId = Math.max(1, Math.round(Number(item.category_id ?? item.categoryId ?? catNums[0] ?? 1) || 1));
    const categoryIdsCsv = sanitizeBlueprintString(
      (catNums.length > 0 ? catNums : [categoryId]).join(','),
      BLUEPRINT_LIMITS.categoryIdsCsvMax
    ) || String(categoryId);
    const categoryName =
      sanitizeBlueprintString(String(item.category_name ?? item.categoryName ?? 'Laptops'), BLUEPRINT_LIMITS.catalogCategoryMax) ||
      'Laptops';

    const model = sanitizeBlueprintString(String(item.model ?? ''), BLUEPRINT_LIMITS.modelMax);
    const description = sanitizeBlueprintString(String(item.description ?? ''), BLUEPRINT_LIMITS.descriptionMax);
    const warrantyInfo = sanitizeBlueprintString(
      String(item.warranty_info ?? item.warrantyInfo ?? '1 Year Local Warranty'),
      BLUEPRINT_LIMITS.warrantyMax
    );
    const priceCentavos = Math.max(0, Math.round(Number(item.price_centavos ?? item.priceCentavos ?? 0) || 0));
    const rawSale = item.sale_price_centavos ?? item.salePriceCentavos;
    const salePriceCentavos =
      rawSale !== null && rawSale !== undefined && Number(rawSale) > 0 ? Math.round(Number(rawSale)) : 0;
    const stockQty = Math.max(0, Math.round(Number(item.stock_qty ?? item.stockQty ?? 0) || 0));
    const statusRaw = String(item.status || 'Active');
    const status: CloudCatalogProduct['status'] =
      statusRaw === 'Inactive' || statusRaw === 'Out of Stock' ? statusRaw : 'Active';
    const isFeatured = Boolean(Number(item.is_featured ?? (item.isFeatured ? 1 : 0)));

    const imagesArr = Array.isArray(item.images) ? (item.images as Array<{ image_url?: string }>) : [];
    const rawImage = String(item.primary_image ?? item.primaryImageUrl ?? imagesArr[0]?.image_url ?? '').trim();
    const safeImage = rawImage.length <= BLUEPRINT_LIMITS.catalogImageUrlMax ? rawImage : '';

    return {
      productId,
      sku,
      name,
      slug,
      brandId,
      brandName,
      categoryId,
      categoryIdsCsv,
      categoryName,
      model,
      description,
      warrantyInfo,
      priceCentavos,
      salePriceCentavos,
      stockQty,
      status,
      isFeatured,
      primaryImageUrl: safeImage,
      updatedAt: serverTimestamp(),
    };
  }, []);

  const resolveCanonicalCatalogDocId = useCallback(
    async (rawProductId: string | number, rawSku?: string): Promise<string> => {
      const skuUpper = String(rawSku || '').trim().toUpperCase();
      const derivedId = sanitizeBlueprintId(deriveProductDocId(rawProductId), BLUEPRINT_LIMITS.productIdMax);
      const cached = cloudCatalog.find(
        (c) =>
          (derivedId && c.productId === derivedId) ||
          (skuUpper && c.sku.toUpperCase() === skuUpper)
      );
      if (cached?.productId) {
        return sanitizeBlueprintId(cached.productId, BLUEPRINT_LIMITS.productIdMax) || derivedId;
      }
      if (derivedId) {
        const directSnap = await getDoc(doc(db, 'storeCatalog', derivedId)).catch(() => null);
        if (directSnap?.exists()) return derivedId;
      }
      if (skuUpper) {
        const skuQuery = query(collection(db, 'storeCatalog'), where('sku', '==', skuUpper), limit(1));
        const skuSnap = await getDocs(skuQuery).catch(() => null);
        if (skuSnap && !skuSnap.empty) {
          return sanitizeBlueprintId(skuSnap.docs[0].id, BLUEPRINT_LIMITS.productIdMax) || derivedId;
        }
      }
      return derivedId || sanitizeBlueprintId(skuUpper || 'item', BLUEPRINT_LIMITS.productIdMax);
    },
    [cloudCatalog]
  );

  const syncSingleProductToCloudCatalog = useCallback(
    async (rawProduct: CloudCatalogInput): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return false;
      }
      const payload = buildCatalogPayload(rawProduct);
      const canonicalId = await resolveCanonicalCatalogDocId(payload.productId, payload.sku.toUpperCase());
      const finalPayload = { ...payload, productId: canonicalId };
      const docPath = `storeCatalog/${canonicalId}`;
      try {
        await setDoc(doc(db, 'storeCatalog', canonicalId), finalPayload);
        clearAdminProductDirty(finalPayload.sku);
        clearAdminStockOverride(finalPayload.sku);
        clearAdminFeaturedOverride(finalPayload.sku);
        clearLocalStockOverride(finalPayload.sku);
        broadcastLiveSync(['products', 'inventory'], 'admin');
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc, buildCatalogPayload, resolveCanonicalCatalogDocId]
  );

  const syncProductsToCloudCatalog = useCallback(
    async (products: CloudCatalogInput[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        throw new Error('Verified Store Admin Google sign-in required.');
      }
      let synced = 0;
      const syncedSkus: string[] = [];
      for (const product of products) {
        const payload = buildCatalogPayload(product);
        const canonicalId = await resolveCanonicalCatalogDocId(payload.productId, payload.sku.toUpperCase());
        const finalPayload = { ...payload, productId: canonicalId };
        const docPath = `storeCatalog/${canonicalId}`;
        try {
          await setDoc(doc(db, 'storeCatalog', canonicalId), finalPayload);
          clearAdminStockOverride(finalPayload.sku);
          clearAdminFeaturedOverride(finalPayload.sku);
          clearLocalStockOverride(finalPayload.sku);
          syncedSkus.push(finalPayload.sku);
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      if (syncedSkus.length > 0) {
        clearAdminProductDirtyBatch(syncedSkus);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
        }
        broadcastLiveSync(['products', 'inventory'], 'admin');
      }
      return synced;
    },
    [firebaseUser, hasAdminCloudDoc, buildCatalogPayload, resolveCanonicalCatalogDocId]
  );

  const deleteProductsFromCloudCatalog = useCallback(
    async (productIds: string[]): Promise<void> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return;
      }
      for (const rawId of productIds) {
        const docId = sanitizeBlueprintId(rawId, BLUEPRINT_LIMITS.productIdMax);
        if (!docId) continue;
        const docPath = `storeCatalog/${docId}`;
        try {
          await deleteDoc(doc(db, 'storeCatalog', docId));
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, docPath);
        }
      }
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const resetCloudStoreData = useCallback(
    async (options?: {
      includeStaff?: boolean;
      resetSettings?: boolean;
      userOverride?: User;
    }): Promise<{ deletedCount: number; skippedImmutable: boolean }> => {
      const activeUser = options?.userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified || (!isRecognizedAdminEmail(activeUser.email) && !hasAdminCloudDoc)) {
        return { deletedCount: 0, skippedImmutable: false };
      }

      const collectionsToClear = ['storeCatalog', 'orders', 'orderTracking', 'payments'];
      if (options?.includeStaff !== false) {
        collectionsToClear.push('staffAccounts', 'staffDirectory');
      }

      let deletedCount = 0;
      for (const colName of collectionsToClear) {
        const snap = await getDocs(collection(db, colName)).catch(() => null);
        if (!snap) continue;
        for (const docSnap of snap.docs) {
          try {
            await deleteDoc(doc(db, colName, docSnap.id));
            deletedCount += 1;
          } catch (error) {
            handleFirestoreError(error, OperationType.DELETE, `${colName}/${docSnap.id}`);
          }
        }
      }

      if (options?.resetSettings !== false) {
        const settingRef = doc(db, 'storeSettings', 'public');
        await setDoc(settingRef, {
          settingId: 'public',
          storeName: 'DAVAO TECH BARGAIN',
          storeTagline: 'Precision PC Hardware & Custom Engineering',
          storeEmail: '',
          storePhone: '',
          storeAddress: '',
          facebookUrl: '',
          messengerUrl: '',
          shippingMode: 'free',
          shippingBaseFeeCentavos: 0,
          shippingFlatFeeCentavos: 0,
          freeShippingThresholdCentavos: 0,
          paymongoMode: 'test',
          gcashEnabled: true,
          gcashMode: 'direct_qr',
          gcashAccountName: '',
          gcashAccountNumber: '',
          gcashQrUrl: '',
          gcashInstructions: 'Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below.',
          bpiEnabled: true,
          bpiAccountName: '',
          bpiAccountNumber: '',
          bpiQrUrl: '',
          bpiInstructions: 'Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below.',
          codEnabled: true,
          cashPaymentEnabled: true,
          updatedAt: serverTimestamp(),
        }).catch((error) => {
          handleFirestoreError(error, OperationType.WRITE, 'storeSettings/public');
        });
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dtb:stock-updated'));
      }
      broadcastLiveSync(['products', 'inventory', 'orders', 'payments', 'settings'], 'admin');
      return { deletedCount, skippedImmutable: true };
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const deductCatalogStockOnCheckout = useCallback(
    async (
      items: Array<{ productId: string | number; sku?: string; quantity: number }>,
      userOverride?: User
    ): Promise<{ deductedSkus: string[] }> => {
      const activeUser = userOverride || firebaseUser;
      const deductedSkus: string[] = [];
      if (!activeUser || !activeUser.emailVerified || items.length === 0) {
        return { deductedSkus };
      }

      for (const item of items) {
        const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
        const skuUpper = String(item.sku || '').trim().toUpperCase();
        const docId = await resolveCanonicalCatalogDocId(item.productId, skuUpper);
        if (!docId) continue;

        const catRef = doc(db, 'storeCatalog', docId);
        try {
          const updatedSku = await runTransaction(db, async (tx) => {
            const snap = await tx.get(catRef);
            if (!snap.exists()) return null;
            const data = snap.data() as Record<string, unknown>;
            const curStatus = String(data.status || 'Active');
            const curStock = Math.max(0, Math.round(Number(data.stockQty ?? 0) || 0));
            if (curStatus !== 'Active' || curStock <= 0) return null;
            const nextStock = Math.max(0, curStock - qty);
            if (nextStock >= curStock) return null;
            const nextStatus: CloudCatalogProduct['status'] =
              nextStock === 0 ? 'Out of Stock' : 'Active';
            tx.update(catRef, {
              stockQty: nextStock,
              status: nextStatus,
              updatedAt: serverTimestamp(),
            });
            return String(data.sku || skuUpper || docId).toUpperCase();
          });
          if (updatedSku) {
            deductedSkus.push(updatedSku);
            clearLocalStockOverride(updatedSku);
          }
        } catch (err) {
          console.warn(`deductCatalogStockOnCheckout skipped for ${docId}:`, err);
        }
      }
      if (deductedSkus.length > 0) {
        broadcastLiveSync(['inventory', 'products'], 'store');
      }
      return { deductedSkus };
    },
    [firebaseUser, resolveCanonicalCatalogDocId]
  );

  const syncStaffAccountsToCloud = useCallback(
    async (records: AdminStaffVaultEntry[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return 0;
      }
      let synced = 0;
      for (const rec of records) {
        const staffKey = sanitizeBlueprintId(rec.staffKey, BLUEPRINT_LIMITS.uidMax);
        const fullName = sanitizeBlueprintString(rec.fullName, BLUEPRINT_LIMITS.fullNameMax);
        const username = sanitizeBlueprintString(rec.username, BLUEPRINT_LIMITS.usernameMax);
        const email = sanitizeBlueprintString(rec.email, BLUEPRINT_LIMITS.emailMax);
        const credentialToken = sanitizeBlueprintString(
          rec.staffSnapshot,
          BLUEPRINT_LIMITS.credentialTokenMax
        );
        if (!staffKey || fullName.length < 2 || username.length < 3 || email.length < 3 || credentialToken.length < 16) {
          continue;
        }
        const docPath = `staffAccounts/${staffKey}`;
        const ref = doc(db, 'staffAccounts', staffKey);
        try {
          const snap = await getDoc(ref);
          const staffPayload = {
            staffKey,
            fullName,
            username,
            email: email.toLowerCase(),
            role: rec.role,
            status: rec.status,
            credentialToken,
          };
          const dirEmailKey = deriveEmailKey(email);
          const dirPayload = {
            emailKey: dirEmailKey,
            email: email.toLowerCase(),
            staffKey,
            fullName,
            role: rec.role,
            status: rec.status,
            updatedAt: serverTimestamp(),
          };
          if (snap.exists()) {
            const existingData = snap.data() as Partial<CloudStaffAccount>;
            const changed = !(
              existingData.fullName === fullName &&
              existingData.username === username &&
              existingData.email === staffPayload.email &&
              existingData.role === rec.role &&
              existingData.status === rec.status &&
              existingData.credentialToken === credentialToken
            );
            if (changed) {
              await updateDoc(ref, {
                fullName,
                username,
                email: staffPayload.email,
                role: rec.role,
                status: rec.status,
                credentialToken,
                updatedAt: serverTimestamp(),
              });
              synced += 1;
            }
          } else {
            await setDoc(ref, {
              ...staffPayload,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            synced += 1;
          }
          if (dirEmailKey.length >= 3) {
            await setDoc(doc(db, 'staffDirectory', dirEmailKey), dirPayload).catch(() => {});
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const deleteStaffAccountsFromCloud = useCallback(
    async (staffKeys: string[]): Promise<void> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return;
      }
      for (const rawKey of staffKeys) {
        const staffKey = sanitizeBlueprintId(rawKey, BLUEPRINT_LIMITS.uidMax);
        if (!staffKey) continue;
        const docPath = `staffAccounts/${staffKey}`;
        try {
          const staffRef = doc(db, 'staffAccounts', staffKey);
          const snap = await getDoc(staffRef);
          const emailVal = snap.exists() ? String((snap.data() as { email?: string }).email || '') : '';
          await deleteDoc(staffRef);
          if (emailVal) {
            const dirKey = deriveEmailKey(emailVal);
            if (dirKey) {
              await deleteDoc(doc(db, 'staffDirectory', dirKey)).catch(() => {});
            }
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, docPath);
        }
      }
    },
    [firebaseUser]
  );

  const fetchStaffAccountFromCloudByEmail = useCallback(
    async (rawEmail: string, userOverride?: User): Promise<CloudStaffAccount | null> => {
      const activeUser = userOverride || firebaseUser;
      const cleanEmail = sanitizeBlueprintString(rawEmail, BLUEPRINT_LIMITS.emailMax).toLowerCase();
      if (!activeUser || !activeUser.emailVerified || !cleanEmail) {
        return null;
      }
      try {
        const q = query(collection(db, 'staffAccounts'), where('email', '==', cleanEmail));
        const snap = await getDocs(q);
        if (snap.empty) return null;
        const d = snap.docs[0];
        const data = d.data() as Omit<CloudStaffAccount, 'id'>;
        return { id: d.id, ...data };
      } catch {
        return null;
      }
    },
    [firebaseUser]
  );

  const syncOwnStaffAccountToCloud = useCallback(
    async (
      input: {
        fullName?: string | null;
        username?: string | null;
        email?: string | null;
        role?: string | null;
        status?: string | null;
        staffSnapshot?: string | null;
      },
      userOverride?: User
    ): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified || !activeUser.email) {
        return false;
      }
      const email = sanitizeBlueprintString(
        input.email || activeUser.email,
        BLUEPRINT_LIMITS.emailMax
      ).toLowerCase();
      if (email !== activeUser.email.trim().toLowerCase()) {
        return false;
      }
      const fullNameRaw = sanitizeBlueprintString(
        input.fullName || activeUser.displayName || 'Store Staff',
        BLUEPRINT_LIMITS.fullNameMax
      );
      const fullName = fullNameRaw.length >= 2 ? fullNameRaw : 'Store Staff';
      const usernameRaw = sanitizeBlueprintString(
        (input.username || email.split('@')[0] || 'staff')
          .toLowerCase()
          .replace(/^@+/, '')
          .replace(/[^a-z0-9._-]/g, ''),
        BLUEPRINT_LIMITS.usernameMax
      );
      const username = usernameRaw.length >= 3 ? usernameRaw : `staff_${Date.now().toString().slice(-4)}`;
      const credentialToken = sanitizeBlueprintString(
        input.staffSnapshot || '',
        BLUEPRINT_LIMITS.credentialTokenMax
      );
      if (credentialToken.length < 16) {
        return false;
      }

      const dirEmailKey = deriveEmailKey(email);

      try {
        const q = query(collection(db, 'staffAccounts'), where('email', '==', email));
        const existingSnap = await getDocs(q);
        if (!existingSnap.empty) {
          const existingDoc = existingSnap.docs[0];
          const existingData = existingDoc.data() as Partial<CloudStaffAccount>;
          if (existingData.status === 'suspended') {
            return false;
          }
          if (existingData.fullName !== fullName || existingData.credentialToken !== credentialToken) {
            await updateDoc(existingDoc.ref, {
              fullName,
              credentialToken,
              updatedAt: serverTimestamp(),
            });
          }
          const resolvedRole = ['Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff'].includes(
            String(existingData.role || '')
          )
            ? String(existingData.role)
            : 'Staff';
          if (dirEmailKey.length >= 3) {
            await setDoc(doc(db, 'staffDirectory', dirEmailKey), {
              emailKey: dirEmailKey,
              email,
              staffKey: String(existingData.staffKey || existingDoc.id),
              fullName,
              role: resolvedRole,
              status: 'active',
              updatedAt: serverTimestamp(),
            }).catch((err) => {
              console.warn('staffDirectory self-sync warning:', err);
            });
          }
          return true;
        }

        const staffKey = sanitizeBlueprintId(deriveStaffDocKey(username, email), BLUEPRINT_LIMITS.uidMax);
        const ref = doc(db, 'staffAccounts', staffKey);
        const docPath = `staffAccounts/${staffKey}`;
        try {
          await setDoc(ref, {
            staffKey,
            fullName,
            username,
            email,
            role: 'Staff',
            status: 'active',
            credentialToken,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (dirEmailKey.length >= 3) {
            await setDoc(doc(db, 'staffDirectory', dirEmailKey), {
              emailKey: dirEmailKey,
              email,
              staffKey,
              fullName,
              role: 'Staff',
              status: 'active',
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
          return true;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, docPath);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'staffAccounts');
      }
    },
    [firebaseUser]
  );

  const fetchAdminAccountFromCloud = useCallback(
    async (userOverride?: User): Promise<CloudAdminAccount | null> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified) {
        return null;
      }
      const uid = sanitizeBlueprintId(activeUser.uid, BLUEPRINT_LIMITS.uidMax);
      try {
        const snap = await getDoc(doc(db, 'admins', uid));
        if (!snap.exists()) return null;
        setHasAdminCloudDoc(true);
        return snap.data() as CloudAdminAccount;
      } catch {
        return null;
      }
    },
    [firebaseUser]
  );

  const syncAdminAccountToCloud = useCallback(
    async (
      input: {
        fullName?: string | null;
        username?: string | null;
        email?: string | null;
        adminSnapshot?: string | null;
      },
      userOverride?: User
    ): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified || !activeUser.email || (!isRecognizedAdminEmail(activeUser.email) && !hasAdminCloudDoc)) {
        return false;
      }
      const uid = sanitizeBlueprintId(activeUser.uid, BLUEPRINT_LIMITS.uidMax);
      const email = sanitizeBlueprintString(input.email || activeUser.email, BLUEPRINT_LIMITS.emailMax).toLowerCase();
      const rawName = sanitizeBlueprintString(
        input.fullName || activeUser.displayName || 'Store Owner',
        BLUEPRINT_LIMITS.fullNameMax
      );
      const fullName = rawName.length >= 2 ? rawName : 'Store Owner';
      const username =
        sanitizeBlueprintString(
          (input.username || email.split('@')[0] || 'admin').toLowerCase().replace(/^@+/, ''),
          BLUEPRINT_LIMITS.usernameMax
        ) || 'admin';
      const credentialToken = sanitizeBlueprintString(
        input.adminSnapshot || '',
        BLUEPRINT_LIMITS.credentialTokenMax
      );

      const docPath = `admins/${uid}`;
      const ref = doc(db, 'admins', uid);
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) {
          const existingData = snap.data() as Partial<CloudAdminAccount> & {
            createdAt?: unknown;
            updatedAt?: unknown;
          };
          if (
            existingData.updatedAt &&
            existingData.email === email &&
            existingData.fullName === fullName &&
            existingData.username === username &&
            existingData.credentialToken === credentialToken
          ) {
            return true;
          }
          await setDoc(ref, {
            uid,
            email,
            fullName,
            username,
            role: 'Admin',
            credentialToken: credentialToken || existingData.credentialToken || '',
            createdAt: existingData.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            uid,
            email,
            fullName,
            username,
            role: 'Admin',
            credentialToken,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        setHasAdminCloudDoc(true);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const deleteAdminAccountFromCloud = useCallback(
    async (userOverride?: User): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified || (!isRecognizedAdminEmail(activeUser.email) && !hasAdminCloudDoc)) {
        return false;
      }
      const uid = sanitizeBlueprintId(activeUser.uid, BLUEPRINT_LIMITS.uidMax);
      const docPath = `admins/${uid}`;
      try {
        await deleteDoc(doc(db, 'admins', uid));
        setHasAdminCloudDoc(false);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const syncStoreContactToCloud = useCallback(
    async (rawInput: Record<string, unknown>): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return false;
      }

      const pickStr = (snake: string, camel: string, fallback = '') =>
        String(rawInput[snake] ?? rawInput[camel] ?? fallback);
      const pickNum = (snake: string, camel: string, fallback = 0) =>
        Math.max(0, Math.round(Number(rawInput[snake] ?? rawInput[camel] ?? fallback) || 0));
      const pickBool = (snake: string, camel: string, fallback = true) => {
        const v = rawInput[snake] ?? rawInput[camel];
        if (v === undefined) return fallback;
        return !(v === '0' || v === false || v === 0 || v === 'false');
      };

      const fbRes = normalizeWebUrlClient(pickStr('facebook_url', 'facebookUrl'));
      const msgRes = normalizeWebUrlClient(pickStr('messenger_url', 'messengerUrl'));
      const shippingRaw = pickStr('shipping_mode', 'shippingMode', 'free');
      const shippingMode: CloudStoreContact['shippingMode'] =
        shippingRaw === 'flat' ? 'flat' : shippingRaw === 'distance' ? 'distance' : 'free';
      const paymongoMode: CloudStoreContact['paymongoMode'] =
        pickStr('paymongo_mode', 'paymongoMode', 'test') === 'live' ? 'live' : 'test';
      const gcashMode: CloudStoreContact['gcashMode'] =
        pickStr('gcash_mode', 'gcashMode', 'direct_qr') === 'paymongo' ? 'paymongo' : 'direct_qr';

      const gcashQrRaw = pickStr('gcash_qr_url', 'gcashQrUrl').trim();
      const bpiQrRaw = pickStr('bpi_qr_url', 'bpiQrUrl').trim();

      const payload = {
        settingId: 'public',
        storeName: sanitizeBlueprintString(pickStr('store_name', 'storeName', 'DAVAO TECH BARGAIN'), BLUEPRINT_LIMITS.storeNameMax),
        storeTagline: sanitizeBlueprintString(pickStr('store_tagline', 'storeTagline'), BLUEPRINT_LIMITS.storeTaglineMax),
        storeEmail: sanitizeBlueprintString(pickStr('store_email', 'storeEmail'), BLUEPRINT_LIMITS.emailMax),
        storePhone: sanitizeBlueprintString(pickStr('store_phone', 'storePhone'), BLUEPRINT_LIMITS.phoneMax),
        storeAddress: sanitizeBlueprintString(pickStr('store_address', 'storeAddress'), BLUEPRINT_LIMITS.storeAddressMax),
        facebookUrl: fbRes.valid ? sanitizeBlueprintString(fbRes.value, BLUEPRINT_LIMITS.socialUrlMax) : '',
        messengerUrl: msgRes.valid ? sanitizeBlueprintString(msgRes.value, BLUEPRINT_LIMITS.socialUrlMax) : '',
        shippingMode,
        shippingBaseFeeCentavos: pickNum('shipping_base_fee_centavos', 'shippingBaseFeeCentavos', 0),
        shippingFlatFeeCentavos: pickNum('shipping_flat_fee_centavos', 'shippingFlatFeeCentavos', 0),
        freeShippingThresholdCentavos: pickNum('free_shipping_threshold_centavos', 'freeShippingThresholdCentavos', 0),
        paymongoMode,
        gcashEnabled: pickBool('gcash_enabled', 'gcashEnabled', true),
        gcashMode,
        gcashAccountName: sanitizeBlueprintString(pickStr('gcash_account_name', 'gcashAccountName'), BLUEPRINT_LIMITS.accountNameMax),
        gcashAccountNumber: sanitizeBlueprintString(pickStr('gcash_account_number', 'gcashAccountNumber'), BLUEPRINT_LIMITS.accountNumberMax),
        gcashQrUrl: gcashQrRaw.length <= BLUEPRINT_LIMITS.qrUrlMax ? gcashQrRaw : '',
        gcashInstructions: sanitizeBlueprintString(pickStr('gcash_instructions', 'gcashInstructions'), BLUEPRINT_LIMITS.instructionsMax),
        bpiEnabled: pickBool('bpi_enabled', 'bpiEnabled', true),
        bpiAccountName: sanitizeBlueprintString(pickStr('bpi_account_name', 'bpiAccountName'), BLUEPRINT_LIMITS.accountNameMax),
        bpiAccountNumber: sanitizeBlueprintString(pickStr('bpi_account_number', 'bpiAccountNumber'), BLUEPRINT_LIMITS.accountNumberMax),
        bpiQrUrl: bpiQrRaw.length <= BLUEPRINT_LIMITS.qrUrlMax ? bpiQrRaw : '',
        bpiInstructions: sanitizeBlueprintString(pickStr('bpi_instructions', 'bpiInstructions'), BLUEPRINT_LIMITS.instructionsMax),
        codEnabled: pickBool('cod_enabled', 'codEnabled', true),
        cashPaymentEnabled: pickBool('cash_payment_enabled', 'cashPaymentEnabled', true),
        updatedAt: serverTimestamp(),
      };

      const docPath = 'storeSettings/public';
      const ref = doc(db, 'storeSettings', 'public');
      try {
        await setDoc(ref, payload);
        markSettingsPendingCloudSync(false);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const normalizeCloudOrderPayloads = useCallback(
    (rawOrder: Record<string, unknown>, ownerUid: string) => {
      const rawNum = String(rawOrder.order_number ?? rawOrder.orderNumber ?? '').trim().toUpperCase();
      const orderNumber = sanitizeBlueprintId(rawNum, BLUEPRINT_LIMITS.orderNumberMax);
      const rawItems = Array.isArray(rawOrder.items)
        ? (rawOrder.items as Record<string, unknown>[])
        : (() => {
            if (typeof rawOrder.itemsJson === 'string') {
              try {
                const parsed = JSON.parse(rawOrder.itemsJson);
                return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
              } catch {
                return [];
              }
            }
            return [];
          })();

      const normalizedItems: CloudOrderItem[] = rawItems.slice(0, 40).map((it, idx) => ({
        id: Number(it.id ?? idx + 1) || idx + 1,
        product_id: Number(it.product_id ?? it.productId ?? 0) || 0,
        product_name:
          sanitizeBlueprintString(String(it.product_name ?? it.productName ?? 'Hardware Item'), 140) ||
          'Hardware Item',
        sku: sanitizeBlueprintString(String(it.sku ?? 'DTB-ITEM'), 48) || 'DTB-ITEM',
        quantity: Math.max(1, Math.round(Number(it.quantity ?? 1) || 1)),
        unit_price_centavos: Math.max(0, Math.round(Number(it.unit_price_centavos ?? it.unitPriceCentavos ?? 0) || 0)),
        line_total_centavos: Math.max(0, Math.round(Number(it.line_total_centavos ?? it.lineTotalCentavos ?? 0) || 0)),
      }));

      let itemsJson = JSON.stringify(normalizedItems);
      if (itemsJson.length > BLUEPRINT_LIMITS.itemsJsonMax) {
        itemsJson = JSON.stringify(normalizedItems.slice(0, 12));
      }
      const itemsSummary =
        sanitizeBlueprintString(
          normalizedItems.length > 0
            ? normalizedItems.map((it) => `${it.quantity}x ${it.product_name}`).join(', ')
            : String(rawOrder.itemsSummary ?? 'Hardware Order'),
          BLUEPRINT_LIMITS.itemsSummaryMax
        ) || 'Hardware Order';

      const customerName =
        sanitizeBlueprintString(String(rawOrder.customer_name ?? rawOrder.customerName ?? 'Customer'), BLUEPRINT_LIMITS.recipientNameMax) ||
        'Customer';
      const customerFirstName =
        sanitizeBlueprintString(customerName.split(/\s+/)[0] || 'Customer', 60) || 'Customer';
      const customerEmail = sanitizeBlueprintString(
        String(rawOrder.customer_email ?? rawOrder.customerEmail ?? '').toLowerCase(),
        BLUEPRINT_LIMITS.emailMax
      );
      const customerPhone = sanitizeBlueprintString(
        String(rawOrder.customer_phone ?? rawOrder.customerPhone ?? ''),
        BLUEPRINT_LIMITS.phoneMax
      );
      const shippingAddress = sanitizeBlueprintString(
        String(rawOrder.shipping_address ?? rawOrder.shippingAddress ?? ''),
        BLUEPRINT_LIMITS.shippingAddressMax
      );
      const city = sanitizeBlueprintString(String(rawOrder.city ?? ''), BLUEPRINT_LIMITS.cityMax);
      const province = sanitizeBlueprintString(String(rawOrder.province ?? ''), BLUEPRINT_LIMITS.provinceMax);
      const postalCode = sanitizeBlueprintString(String(rawOrder.postal_code ?? rawOrder.postalCode ?? ''), BLUEPRINT_LIMITS.postalCodeMax);
      const landmarkLabel = sanitizeBlueprintString(
        String(rawOrder.landmark_label ?? rawOrder.landmarkLabel ?? ''),
        BLUEPRINT_LIMITS.landmarkMax
      );
      const orderNotes = sanitizeBlueprintString(String(rawOrder.notes ?? rawOrder.orderNotes ?? ''), BLUEPRINT_LIMITS.orderNotesMax);
      const shippingMethod =
        sanitizeBlueprintString(String(rawOrder.shipping_method ?? rawOrder.shippingMethod ?? 'Door-to-Door Delivery'), 80) ||
        'Door-to-Door Delivery';
      const cityProvinceLabel = sanitizeBlueprintString(
        shippingMethod === 'Store Pick Up'
          ? 'Store Pick Up · Davao City Hub'
          : [city, province, postalCode].filter(Boolean).join(', ') || 'Philippines',
        BLUEPRINT_LIMITS.cityProvinceLabelMax
      );

      const allowedOrderStatuses = [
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
      const rawOrderStatus = String(rawOrder.order_status ?? rawOrder.orderStatus ?? 'Processing');
      const orderStatus = allowedOrderStatuses.includes(rawOrderStatus) ? rawOrderStatus : 'Processing';

      const allowedPaymentStatuses = ['Pending', 'Paid', 'Failed', 'Cancelled', 'Refunded', 'Partially Refunded'];
      const rawPayStatus = String(rawOrder.payment_status ?? rawOrder.paymentStatus ?? 'Pending');
      const paymentStatus = allowedPaymentStatuses.includes(rawPayStatus) ? rawPayStatus : 'Pending';

      const clampLat = (val: unknown) => {
        const n = Number(val);
        return Number.isFinite(n) && n >= -90 && n <= 90 ? n : 0;
      };
      const clampLng = (val: unknown) => {
        const n = Number(val);
        return Number.isFinite(n) && n >= -180 && n <= 180 ? n : 0;
      };
      const hasNum = (val: unknown) => val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));

      const hasCustomerCoords = Boolean(
        rawOrder.hasCustomerCoords ??
          (hasNum(rawOrder.customer_lat ?? rawOrder.customerLat) && hasNum(rawOrder.customer_lng ?? rawOrder.customerLng))
      );
      const customerLat = hasCustomerCoords ? clampLat(rawOrder.customer_lat ?? rawOrder.customerLat) : 0;
      const customerLng = hasCustomerCoords ? clampLng(rawOrder.customer_lng ?? rawOrder.customerLng) : 0;

      const hasRiderCoords = Boolean(
        rawOrder.hasRiderCoords ??
          (hasNum(rawOrder.rider_lat ?? rawOrder.riderLat) && hasNum(rawOrder.rider_lng ?? rawOrder.riderLng))
      );
      const riderLat = hasRiderCoords ? clampLat(rawOrder.rider_lat ?? rawOrder.riderLat) : 0;
      const riderLng = hasRiderCoords ? clampLng(rawOrder.rider_lng ?? rawOrder.riderLng) : 0;
      const rawHeading = Number(rawOrder.rider_heading ?? rawOrder.riderHeading ?? 0);
      const riderHeading = Number.isFinite(rawHeading) ? ((rawHeading % 360) + 360) % 360 : 0;

      const createdAtIso =
        sanitizeBlueprintString(String(rawOrder.created_at ?? rawOrder.createdAtIso ?? new Date().toISOString()), BLUEPRINT_LIMITS.isoTimestampMax) ||
        new Date().toISOString();

      const commonMeta = {
        orderNumber,
        customerUid: sanitizeBlueprintString(String(rawOrder.customerUid ?? ownerUid), BLUEPRINT_LIMITS.uidMax),
        landmarkLabel,
        itemsSummary,
        itemsJson,
        subtotalCentavos: Math.max(0, Math.round(Number(rawOrder.subtotal_centavos ?? rawOrder.subtotalCentavos ?? 0) || 0)),
        discountCentavos: Math.max(0, Math.round(Number(rawOrder.discount_centavos ?? rawOrder.discountCentavos ?? 0) || 0)),
        shippingFeeCentavos: Math.max(0, Math.round(Number(rawOrder.shipping_fee_centavos ?? rawOrder.shippingFeeCentavos ?? 0) || 0)),
        totalCentavos: Math.max(0, Math.round(Number(rawOrder.total_centavos ?? rawOrder.totalCentavos ?? 0) || 0)),
        orderStatus,
        paymentStatus,
        paymentMethod:
          sanitizeBlueprintString(String(rawOrder.payment_method ?? rawOrder.paymentMethod ?? 'Direct'), 60) || 'Direct',
        shippingMethod,
        carrier: sanitizeBlueprintString(String(rawOrder.carrier ?? ''), BLUEPRINT_LIMITS.carrierMax),
        trackingNumber: sanitizeBlueprintString(
          String(rawOrder.tracking_number ?? rawOrder.trackingNumber ?? ''),
          BLUEPRINT_LIMITS.trackingNumberMax
        ),
        estimatedDelivery: sanitizeBlueprintString(
          String(rawOrder.estimated_delivery ?? rawOrder.estimatedDelivery ?? ''),
          BLUEPRINT_LIMITS.estimatedDeliveryMax
        ),
        customerLat,
        customerLng,
        hasCustomerCoords,
        riderLat,
        riderLng,
        riderHeading,
        hasRiderCoords,
        riderName: sanitizeBlueprintString(String(rawOrder.rider_name ?? rawOrder.riderName ?? ''), BLUEPRINT_LIMITS.riderNameMax),
        riderPhone: sanitizeBlueprintString(String(rawOrder.rider_phone ?? rawOrder.riderPhone ?? ''), BLUEPRINT_LIMITS.phoneMax),
        riderStatus: sanitizeBlueprintString(
          String(rawOrder.rider_status ?? rawOrder.riderStatus ?? ''),
          BLUEPRINT_LIMITS.riderStatusMax
        ),
        riderUpdatedAt: sanitizeBlueprintString(
          String(rawOrder.rider_updated_at ?? rawOrder.riderUpdatedAt ?? ''),
          BLUEPRINT_LIMITS.isoTimestampMax
        ),
        createdAtIso,
      };

      const fullOrderDoc = {
        ...commonMeta,
        customerName,
        customerEmail,
        customerPhone,
        shippingAddress,
        city,
        province,
        postalCode,
        orderNotes,
        riderEmail: sanitizeBlueprintString(
          String(rawOrder.rider_email ?? rawOrder.riderEmail ?? ''),
          BLUEPRINT_LIMITS.emailMax
        ).toLowerCase(),
      };

      const trackingDoc = {
        ...commonMeta,
        customerFirstName,
        cityProvinceLabel,
      };

      return { orderNumber, fullOrderDoc, trackingDoc };
    },
    []
  );

  const syncOrderToCloud = useCallback(
    async (rawOrder: Record<string, unknown>, userOverride?: User): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified) {
        return false;
      }
      const { orderNumber, fullOrderDoc, trackingDoc } = normalizeCloudOrderPayloads(
        rawOrder,
        activeUser.uid
      );
      if (!orderNumber || orderNumber.length < 4) return false;

      const orderRef = doc(db, 'orders', orderNumber);
      const trackRef = doc(db, 'orderTracking', orderNumber);
      try {
        const orderSnap = await getDoc(orderRef);
        if (orderSnap.exists()) {
          await updateDoc(orderRef, {
            orderStatus: fullOrderDoc.orderStatus,
            paymentStatus: fullOrderDoc.paymentStatus,
            carrier: fullOrderDoc.carrier,
            trackingNumber: fullOrderDoc.trackingNumber,
            estimatedDelivery: fullOrderDoc.estimatedDelivery,
            landmarkLabel: fullOrderDoc.landmarkLabel,
            customerLat: fullOrderDoc.customerLat,
            customerLng: fullOrderDoc.customerLng,
            hasCustomerCoords: fullOrderDoc.hasCustomerCoords,
            riderLat: fullOrderDoc.riderLat,
            riderLng: fullOrderDoc.riderLng,
            riderHeading: fullOrderDoc.riderHeading,
            hasRiderCoords: fullOrderDoc.hasRiderCoords,
            riderName: fullOrderDoc.riderName,
            riderPhone: fullOrderDoc.riderPhone,
            riderEmail: fullOrderDoc.riderEmail,
            riderStatus: fullOrderDoc.riderStatus,
            riderUpdatedAt: fullOrderDoc.riderUpdatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(orderRef, {
            ...fullOrderDoc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        const trackSnap = await getDoc(trackRef);
        if (trackSnap.exists()) {
          await updateDoc(trackRef, {
            orderStatus: trackingDoc.orderStatus,
            paymentStatus: trackingDoc.paymentStatus,
            carrier: trackingDoc.carrier,
            trackingNumber: trackingDoc.trackingNumber,
            estimatedDelivery: trackingDoc.estimatedDelivery,
            landmarkLabel: trackingDoc.landmarkLabel,
            customerLat: trackingDoc.customerLat,
            customerLng: trackingDoc.customerLng,
            hasCustomerCoords: trackingDoc.hasCustomerCoords,
            riderLat: trackingDoc.riderLat,
            riderLng: trackingDoc.riderLng,
            riderHeading: trackingDoc.riderHeading,
            hasRiderCoords: trackingDoc.hasRiderCoords,
            riderName: trackingDoc.riderName,
            riderPhone: trackingDoc.riderPhone,
            riderStatus: trackingDoc.riderStatus,
            riderUpdatedAt: trackingDoc.riderUpdatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(trackRef, {
            ...trackingDoc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return true;
      } catch (error) {
        console.warn('syncOrderToCloud skipped or failed:', error);
        return false;
      }
    },
    [firebaseUser, normalizeCloudOrderPayloads]
  );

  const reconcileOrdersToCloud = useCallback(
    async (ordersList: Record<string, unknown>[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified) return 0;
      const isOperator = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc || isActiveCloudStaff;
      if (!isOperator) return 0;
      const existingNums = new Set(cloudOrders.map((o) => o.orderNumber.toUpperCase()));
      let count = 0;
      for (const ord of ordersList.slice(0, 30)) {
        const num = sanitizeBlueprintId(
          String(ord.order_number ?? ord.orderNumber ?? '').trim().toUpperCase(),
          BLUEPRINT_LIMITS.orderNumberMax
        );
        if (!num || existingNums.has(num)) continue;
        const ok = await syncOrderToCloud(ord);
        if (ok) count += 1;
      }
      return count;
    },
    [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff, cloudOrders, syncOrderToCloud]
  );

  const updateCloudOrderTracking = useCallback(
    async (rawOrderNumber: string, updates: CloudOrderUpdateInput): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified) return false;
      const isOperator = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc || isActiveCloudStaff;
      if (!isOperator) return false;

      const orderNumber = sanitizeBlueprintId(rawOrderNumber.trim().toUpperCase(), BLUEPRINT_LIMITS.orderNumberMax);
      if (!orderNumber || orderNumber.length < 4) return false;

      const orderRef = doc(db, 'orders', orderNumber);
      const trackRef = doc(db, 'orderTracking', orderNumber);
      try {
        const snap = await getDoc(orderRef);
        const existingCloud = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        const baseOrder: Record<string, unknown> = existingCloud || updates.fallbackOrder || {
          orderNumber,
          customerName: 'Customer',
          itemsSummary: 'Hardware Order',
          itemsJson: '[]',
        };

        const merged: Record<string, unknown> = {
          ...baseOrder,
          orderNumber,
        };
        if (updates.orderStatus !== undefined) merged.orderStatus = updates.orderStatus;
        if (updates.paymentStatus !== undefined) merged.paymentStatus = updates.paymentStatus;
        if (updates.carrier !== undefined) merged.carrier = updates.carrier;
        if (updates.trackingNumber !== undefined) merged.trackingNumber = updates.trackingNumber;
        if (updates.estimatedDelivery !== undefined) merged.estimatedDelivery = updates.estimatedDelivery;
        if (updates.landmarkLabel !== undefined) merged.landmarkLabel = updates.landmarkLabel;
        if (updates.customerLat !== undefined && updates.customerLng !== undefined) {
          if (updates.customerLat !== null && updates.customerLng !== null) {
            merged.customerLat = updates.customerLat;
            merged.customerLng = updates.customerLng;
            merged.hasCustomerCoords = true;
          }
        }
        if (updates.riderLat !== undefined && updates.riderLng !== undefined) {
          if (updates.riderLat !== null && updates.riderLng !== null) {
            merged.riderLat = updates.riderLat;
            merged.riderLng = updates.riderLng;
            merged.hasRiderCoords = true;
          }
        }
        if (updates.riderHeading !== undefined && updates.riderHeading !== null) {
          merged.riderHeading = updates.riderHeading;
        }
        if (updates.riderName !== undefined) merged.riderName = updates.riderName;
        if (updates.riderPhone !== undefined) merged.riderPhone = updates.riderPhone;
        if (updates.riderEmail !== undefined) merged.riderEmail = updates.riderEmail;
        if (updates.riderStatus !== undefined) merged.riderStatus = updates.riderStatus;
        if (updates.riderUpdatedAt !== undefined) merged.riderUpdatedAt = updates.riderUpdatedAt;

        const { fullOrderDoc, trackingDoc } = normalizeCloudOrderPayloads(merged, String(merged.customerUid || ''));

        if (existingCloud) {
          await updateDoc(orderRef, {
            orderStatus: fullOrderDoc.orderStatus,
            paymentStatus: fullOrderDoc.paymentStatus,
            carrier: fullOrderDoc.carrier,
            trackingNumber: fullOrderDoc.trackingNumber,
            estimatedDelivery: fullOrderDoc.estimatedDelivery,
            landmarkLabel: fullOrderDoc.landmarkLabel,
            customerLat: fullOrderDoc.customerLat,
            customerLng: fullOrderDoc.customerLng,
            hasCustomerCoords: fullOrderDoc.hasCustomerCoords,
            riderLat: fullOrderDoc.riderLat,
            riderLng: fullOrderDoc.riderLng,
            riderHeading: fullOrderDoc.riderHeading,
            hasRiderCoords: fullOrderDoc.hasRiderCoords,
            riderName: fullOrderDoc.riderName,
            riderPhone: fullOrderDoc.riderPhone,
            riderEmail: fullOrderDoc.riderEmail,
            riderStatus: fullOrderDoc.riderStatus,
            riderUpdatedAt: fullOrderDoc.riderUpdatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(orderRef, {
            ...fullOrderDoc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        const trackSnap = await getDoc(trackRef);
        if (trackSnap.exists()) {
          await updateDoc(trackRef, {
            orderStatus: trackingDoc.orderStatus,
            paymentStatus: trackingDoc.paymentStatus,
            carrier: trackingDoc.carrier,
            trackingNumber: trackingDoc.trackingNumber,
            estimatedDelivery: trackingDoc.estimatedDelivery,
            landmarkLabel: trackingDoc.landmarkLabel,
            customerLat: trackingDoc.customerLat,
            customerLng: trackingDoc.customerLng,
            hasCustomerCoords: trackingDoc.hasCustomerCoords,
            riderLat: trackingDoc.riderLat,
            riderLng: trackingDoc.riderLng,
            riderHeading: trackingDoc.riderHeading,
            hasRiderCoords: trackingDoc.hasRiderCoords,
            riderName: trackingDoc.riderName,
            riderPhone: trackingDoc.riderPhone,
            riderStatus: trackingDoc.riderStatus,
            riderUpdatedAt: trackingDoc.riderUpdatedAt,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(trackRef, {
            ...trackingDoc,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        return true;
      } catch (error) {
        console.warn('updateCloudOrderTracking error:', error);
        return false;
      }
    },
    [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff, normalizeCloudOrderPayloads]
  );

  const subscribeCloudOrderTracking = useCallback(
    (
      rawOrderNumber: string,
      onUpdate: (tracking: CloudOrderTrackingRecord | null) => void
    ): (() => void) => {
      const orderNumber = sanitizeBlueprintId(rawOrderNumber.trim().toUpperCase(), BLUEPRINT_LIMITS.orderNumberMax);
      if (!orderNumber || orderNumber.length < 4) {
        onUpdate(null);
        return () => {};
      }
      const ref = doc(db, 'orderTracking', orderNumber);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (!snap.exists()) {
            onUpdate(null);
            return;
          }
          const raw = snap.data() as Record<string, unknown>;
          onUpdate({
            orderNumber: String(raw.orderNumber || orderNumber),
            customerUid: String(raw.customerUid || ''),
            customerFirstName: String(raw.customerFirstName || 'Customer'),
            cityProvinceLabel: String(raw.cityProvinceLabel || ''),
            landmarkLabel: String(raw.landmarkLabel || ''),
            itemsSummary: String(raw.itemsSummary || 'Hardware Order'),
            itemsJson: String(raw.itemsJson || '[]'),
            subtotalCentavos: Math.max(0, Math.round(Number(raw.subtotalCentavos ?? 0) || 0)),
            discountCentavos: Math.max(0, Math.round(Number(raw.discountCentavos ?? 0) || 0)),
            shippingFeeCentavos: Math.max(0, Math.round(Number(raw.shippingFeeCentavos ?? 0) || 0)),
            totalCentavos: Math.max(0, Math.round(Number(raw.totalCentavos ?? 0) || 0)),
            orderStatus: String(raw.orderStatus || 'Processing'),
            paymentStatus: String(raw.paymentStatus || 'Pending'),
            paymentMethod: String(raw.paymentMethod || 'Direct'),
            shippingMethod: String(raw.shippingMethod || 'Door-to-Door Delivery'),
            carrier: String(raw.carrier || ''),
            trackingNumber: String(raw.trackingNumber || ''),
            estimatedDelivery: String(raw.estimatedDelivery || ''),
            customerLat: Number(raw.customerLat ?? 0) || 0,
            customerLng: Number(raw.customerLng ?? 0) || 0,
            hasCustomerCoords: Boolean(raw.hasCustomerCoords),
            riderLat: Number(raw.riderLat ?? 0) || 0,
            riderLng: Number(raw.riderLng ?? 0) || 0,
            riderHeading: Number(raw.riderHeading ?? 0) || 0,
            hasRiderCoords: Boolean(raw.hasRiderCoords),
            riderName: String(raw.riderName || ''),
            riderPhone: String(raw.riderPhone || ''),
            riderStatus: String(raw.riderStatus || ''),
            riderUpdatedAt: String(raw.riderUpdatedAt || ''),
            createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
          });
        },
        (error) => {
          console.warn('subscribeCloudOrderTracking warning:', error);
          onUpdate(null);
        }
      );
      return unsub;
    },
    []
  );

  const fetchCloudOrderTrackingOnce = useCallback(
    async (rawOrderNumber: string): Promise<CloudOrderTrackingRecord | null> => {
      const orderNumber = sanitizeBlueprintId(rawOrderNumber.trim().toUpperCase(), BLUEPRINT_LIMITS.orderNumberMax);
      if (!orderNumber || orderNumber.length < 4) return null;
      try {
        const snap = await getDoc(doc(db, 'orderTracking', orderNumber));
        if (!snap.exists()) return null;
        const raw = snap.data() as Record<string, unknown>;
        return {
          orderNumber: String(raw.orderNumber || orderNumber),
          customerUid: String(raw.customerUid || ''),
          customerFirstName: String(raw.customerFirstName || 'Customer'),
          cityProvinceLabel: String(raw.cityProvinceLabel || ''),
          landmarkLabel: String(raw.landmarkLabel || ''),
          itemsSummary: String(raw.itemsSummary || 'Hardware Order'),
          itemsJson: String(raw.itemsJson || '[]'),
          subtotalCentavos: Math.max(0, Math.round(Number(raw.subtotalCentavos ?? 0) || 0)),
          discountCentavos: Math.max(0, Math.round(Number(raw.discountCentavos ?? 0) || 0)),
          shippingFeeCentavos: Math.max(0, Math.round(Number(raw.shippingFeeCentavos ?? 0) || 0)),
          totalCentavos: Math.max(0, Math.round(Number(raw.totalCentavos ?? 0) || 0)),
          orderStatus: String(raw.orderStatus || 'Processing'),
          paymentStatus: String(raw.paymentStatus || 'Pending'),
          paymentMethod: String(raw.paymentMethod || 'Direct'),
          shippingMethod: String(raw.shippingMethod || 'Door-to-Door Delivery'),
          carrier: String(raw.carrier || ''),
          trackingNumber: String(raw.trackingNumber || ''),
          estimatedDelivery: String(raw.estimatedDelivery || ''),
          customerLat: Number(raw.customerLat ?? 0) || 0,
          customerLng: Number(raw.customerLng ?? 0) || 0,
          hasCustomerCoords: Boolean(raw.hasCustomerCoords),
          riderLat: Number(raw.riderLat ?? 0) || 0,
          riderLng: Number(raw.riderLng ?? 0) || 0,
          riderHeading: Number(raw.riderHeading ?? 0) || 0,
          hasRiderCoords: Boolean(raw.hasRiderCoords),
          riderName: String(raw.riderName || ''),
          riderPhone: String(raw.riderPhone || ''),
          riderStatus: String(raw.riderStatus || ''),
          riderUpdatedAt: String(raw.riderUpdatedAt || ''),
          createdAtIso: String(raw.createdAtIso || new Date().toISOString()),
        };
      } catch {
        return null;
      }
    },
    []
  );

  const syncCategoriesToCloud = useCallback(
    async (
      categoriesList: Array<{ id: number; parent_group: string; name: string; slug: string; product_count?: number }>
    ): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return 0;
      }
      let synced = 0;
      for (const cat of categoriesList.slice(0, 100)) {
        const numericId = Math.max(1, Math.round(Number(cat.id) || 1));
        const categoryId = sanitizeBlueprintId(String(numericId), 64);
        const name = sanitizeBlueprintString(cat.name, BLUEPRINT_LIMITS.categoryMax);
        const slug = sanitizeBlueprintString(
          cat.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          BLUEPRINT_LIMITS.slugMax
        );
        const parentGroup = sanitizeBlueprintString(
          cat.parent_group || 'COMPONENTS',
          BLUEPRINT_LIMITS.parentGroupMax
        ) || 'COMPONENTS';
        if (!categoryId || !name || !slug) continue;
        const docPath = `storeCategories/${categoryId}`;
        try {
          await setDoc(doc(db, 'storeCategories', categoryId), {
            categoryId,
            numericId,
            parentGroup,
            name,
            slug,
            productCount: Math.max(0, Math.round(Number(cat.product_count ?? 0) || 0)),
            updatedAt: serverTimestamp(),
          });
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const deleteCategoryFromCloud = useCallback(
    async (rawId: number | string): Promise<void> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return;
      }
      const categoryId = sanitizeBlueprintId(String(rawId), 64);
      if (!categoryId) return;
      const docPath = `storeCategories/${categoryId}`;
      try {
        await deleteDoc(doc(db, 'storeCategories', categoryId));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const syncBrandsToCloud = useCallback(
    async (brandsList: Array<{ id: number; name: string; slug: string; country?: string }>): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || (!isRecognizedAdminEmail(firebaseUser.email) && !hasAdminCloudDoc)) {
        return 0;
      }
      let synced = 0;
      for (const br of brandsList.slice(0, 60)) {
        const numericId = Math.max(1, Math.round(Number(br.id) || 1));
        const brandId = sanitizeBlueprintId(String(numericId), 64);
        const name = sanitizeBlueprintString(br.name, BLUEPRINT_LIMITS.brandMax);
        const slug = sanitizeBlueprintString(
          br.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          BLUEPRINT_LIMITS.slugMax
        );
        const country = sanitizeBlueprintString(br.country || '', BLUEPRINT_LIMITS.countryMax);
        if (!brandId || !name || !slug) continue;
        const docPath = `storeBrands/${brandId}`;
        try {
          await setDoc(doc(db, 'storeBrands', brandId), {
            brandId,
            numericId,
            name,
            slug,
            country,
            updatedAt: serverTimestamp(),
          });
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser, hasAdminCloudDoc]
  );

  const syncPaymentToCloud = useCallback(
    async (rawPayment: Record<string, unknown>, userOverride?: User): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified) {
        return false;
      }
      const rawOrderNum = String(rawPayment.order_number ?? rawPayment.orderNumber ?? '').trim().toUpperCase();
      const orderNumber = sanitizeBlueprintId(rawOrderNum, BLUEPRINT_LIMITS.orderNumberMax);
      if (!orderNumber || orderNumber.length < 4) return false;

      const rawPayId = String(rawPayment.paymentId ?? rawPayment.transaction_ref ?? `pay_${orderNumber}`);
      const paymentId = sanitizeBlueprintId(rawPayId, BLUEPRINT_LIMITS.paymentIdMax);
      if (!paymentId || paymentId.length < 4) return false;

      const allowedPayStatuses = ['Pending', 'Paid', 'Failed', 'Cancelled', 'Refunded', 'Partially Refunded'];
      const rawStatus = String(rawPayment.status ?? 'Pending');
      const status = allowedPayStatuses.includes(rawStatus) ? rawStatus : 'Pending';

      const docPath = `payments/${paymentId}`;
      const payRef = doc(db, 'payments', paymentId);
      const payload = {
        paymentId,
        orderNumber,
        transactionRef: sanitizeBlueprintString(
          String(rawPayment.transaction_ref ?? rawPayment.transactionRef ?? `TX-${orderNumber}`),
          BLUEPRINT_LIMITS.transactionRefMax
        ) || `TX-${orderNumber}`,
        customerUid: sanitizeBlueprintString(
          String(rawPayment.customerUid ?? activeUser.uid),
          BLUEPRINT_LIMITS.uidMax
        ),
        customerName: sanitizeBlueprintString(
          String(rawPayment.customer_name ?? rawPayment.customerName ?? 'Customer'),
          BLUEPRINT_LIMITS.recipientNameMax
        ) || 'Customer',
        customerEmail: sanitizeBlueprintString(
          String(rawPayment.customer_email ?? rawPayment.customerEmail ?? activeUser.email ?? '').toLowerCase(),
          BLUEPRINT_LIMITS.emailMax
        ),
        paymentMethod: sanitizeBlueprintString(
          String(rawPayment.payment_method ?? rawPayment.paymentMethod ?? 'Direct'),
          BLUEPRINT_LIMITS.paymentMethodMax
        ) || 'Direct',
        provider: sanitizeBlueprintString(
          String(rawPayment.provider ?? 'Store Direct QR'),
          BLUEPRINT_LIMITS.providerMax
        ),
        checkoutSessionId: sanitizeBlueprintString(
          String(rawPayment.checkout_session_id ?? rawPayment.checkoutSessionId ?? ''),
          BLUEPRINT_LIMITS.checkoutSessionIdMax
        ),
        amountCentavos: Math.max(0, Math.round(Number(rawPayment.amount_centavos ?? rawPayment.amountCentavos ?? 0) || 0)),
        status,
        isSimulated: Boolean(rawPayment.isSimulated ?? Number(rawPayment.is_simulated ?? 0) === 1),
        rawMetadataJson: sanitizeBlueprintString(
          String(rawPayment.raw_metadata_json ?? rawPayment.rawMetadataJson ?? '{}'),
          BLUEPRINT_LIMITS.rawMetadataJsonMax
        ) || '{}',
        createdAtIso: sanitizeBlueprintString(
          String(rawPayment.created_at ?? rawPayment.createdAtIso ?? new Date().toISOString()),
          BLUEPRINT_LIMITS.isoTimestampMax
        ) || new Date().toISOString(),
      };

      try {
        const snap = await getDoc(payRef);
        if (!snap.exists()) {
          await setDoc(payRef, {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        return true;
      } catch (error) {
        console.warn('syncPaymentToCloud skipped or failed:', error);
        return false;
      }
    },
    [firebaseUser]
  );

  const updateCloudPaymentStatus = useCallback(
    async (input: {
      paymentId?: string;
      orderNumber: string;
      status: 'Pending' | 'Paid' | 'Failed' | 'Cancelled' | 'Refunded' | 'Partially Refunded';
      rawMetadataJson?: string;
      alsoUpdateOrderStatus?: string;
    }): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified) return false;
      const isOperator = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc || isActiveCloudStaff;
      if (!isOperator) return false;

      const orderNumber = sanitizeBlueprintId(input.orderNumber.trim().toUpperCase(), BLUEPRINT_LIMITS.orderNumberMax);
      const paymentId = sanitizeBlueprintId(
        input.paymentId || `pay_${orderNumber}`,
        BLUEPRINT_LIMITS.paymentIdMax
      );
      if (!paymentId || paymentId.length < 4) return false;

      const payRef = doc(db, 'payments', paymentId);
      const docPath = `payments/${paymentId}`;
      try {
        const snap = await getDoc(payRef);
        if (snap.exists()) {
          const existingData = snap.data() as Record<string, unknown>;
          const updateFields: Record<string, unknown> = {
            status: input.status,
            updatedAt: serverTimestamp(),
          };
          if (input.rawMetadataJson !== undefined) {
            updateFields.rawMetadataJson = sanitizeBlueprintString(
              input.rawMetadataJson,
              BLUEPRINT_LIMITS.rawMetadataJsonMax
            );
          } else if (existingData.rawMetadataJson !== undefined) {
            updateFields.rawMetadataJson = String(existingData.rawMetadataJson || '{}');
          }
          await updateDoc(payRef, updateFields);
        }
        if (orderNumber && orderNumber.length >= 4) {
          await updateCloudOrderTracking(orderNumber, {
            paymentStatus: input.status,
            ...(input.alsoUpdateOrderStatus ? { orderStatus: input.alsoUpdateOrderStatus } : {}),
          });
        }
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff, updateCloudOrderTracking]
  );

  const adjustCatalogStockInCloud = useCallback(
    async (input: {
      productId: string | number;
      productName: string;
      sku: string;
      changeType: 'Restock' | 'Sale' | 'Adjustment' | 'Return' | 'Damaged' | 'Reserve';
      quantityChange: number;
      previousStock: number;
      newStock: number;
      reason: string;
      actorName?: string;
      actorEmail?: string;
      fallbackProduct?: CloudCatalogInput;
    }): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified) return false;
      const isAdminUser = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc;
      if (!isAdminUser && !isActiveCloudStaff) return false;

      const skuUpper = String(input.sku || '').trim().toUpperCase();
      const productId = await resolveCanonicalCatalogDocId(input.productId, skuUpper);
      const nextStock = Math.max(0, Math.round(Number(input.newStock) || 0));
      const prevStock = Math.max(0, Math.round(Number(input.previousStock) || 0));
      const defaultStatus: CloudCatalogProduct['status'] = nextStock <= 0 ? 'Out of Stock' : 'Active';

      const catRef = doc(db, 'storeCatalog', productId);
      let catalogUpdated = false;
      try {
        const catSnap = await getDoc(catRef);
        if (catSnap.exists()) {
          const existingStatus = String((catSnap.data() as Record<string, unknown>).status || '');
          const nextStatus: CloudCatalogProduct['status'] =
            existingStatus === 'Inactive' ? 'Inactive' : defaultStatus;
          await updateDoc(catRef, {
            stockQty: nextStock,
            status: nextStatus,
            updatedAt: serverTimestamp(),
          });
          catalogUpdated = true;
        } else if (isAdminUser) {
          const vaultMatch = skuUpper
            ? getAdminCatalogVault().find((v) => v.sku.toUpperCase() === skuUpper)
            : undefined;
          const baseFallback: CloudCatalogInput | undefined =
            input.fallbackProduct || vaultMatch
              ? {
                  ...(vaultMatch || {}),
                  ...(input.fallbackProduct || {}),
                  id: productId,
                  productId,
                  sku: skuUpper || String((input.fallbackProduct as Record<string, unknown> | undefined)?.sku || vaultMatch?.sku || productId),
                  name: input.productName || String((input.fallbackProduct as Record<string, unknown> | undefined)?.name || vaultMatch?.name || 'Product'),
                  price_centavos:
                    Number((input.fallbackProduct as Record<string, unknown> | undefined)?.price_centavos ?? (input.fallbackProduct as Record<string, unknown> | undefined)?.priceCentavos ?? 0) ||
                    vaultMatch?.priceCentavos ||
                    0,
                }
              : undefined;
          if (baseFallback) {
            const payload = buildCatalogPayload(baseFallback);
            const fallbackStatus =
              payload.status === 'Inactive' ? 'Inactive' : defaultStatus;
            await setDoc(catRef, {
              ...payload,
              productId,
              stockQty: nextStock,
              status: fallbackStatus,
              updatedAt: serverTimestamp(),
            });
            catalogUpdated = true;
          }
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `storeCatalog/${productId}`);
      }

      if (!catalogUpdated) {
        return false;
      }

      const logId = sanitizeBlueprintId(
        `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        BLUEPRINT_LIMITS.logIdMax
      );
      const logPath = `inventoryLogs/${logId}`;
      try {
        await setDoc(doc(db, 'inventoryLogs', logId), {
          logId,
          productId,
          productName: sanitizeBlueprintString(input.productName || 'Hardware Item', BLUEPRINT_LIMITS.productNameMax) || 'Hardware Item',
          sku: sanitizeBlueprintString(input.sku || `SKU-${productId}`, BLUEPRINT_LIMITS.skuMax) || `SKU-${productId}`,
          changeType: input.changeType,
          quantityChange: Math.round(Number(input.quantityChange) || 0),
          previousStock: prevStock,
          newStock: nextStock,
          reason: sanitizeBlueprintString(input.reason || 'Stock adjustment', BLUEPRINT_LIMITS.reasonMax),
          actorName: sanitizeBlueprintString(
            input.actorName || firebaseUser.displayName || 'Store Operator',
            BLUEPRINT_LIMITS.fullNameMax
          ) || 'Store Operator',
          actorEmail: sanitizeBlueprintString(
            (input.actorEmail || firebaseUser.email || '').toLowerCase(),
            BLUEPRINT_LIMITS.emailMax
          ),
          createdAtIso: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
        clearLocalStockOverride(input.sku);
        clearAdminStockOverride(input.sku);
        clearAdminProductDirty(input.sku);
        broadcastLiveSync(['inventory', 'products'], isAdminUser ? 'admin' : 'staff');
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, logPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff, buildCatalogPayload, resolveCanonicalCatalogDocId]
  );

  const updateCloudInquiryStatus = useCallback(
    async (
      inquiryId: string,
      status: 'Open' | 'In Progress' | 'Resolved'
    ): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified) return false;
      const isOperator = isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc || isActiveCloudStaff;
      if (!isOperator) return false;
      const safeId = sanitizeBlueprintId(inquiryId, BLUEPRINT_LIMITS.uidMax);
      if (!safeId) return false;
      const docPath = `inquiries/${safeId}`;
      try {
        await updateDoc(doc(db, 'inquiries', safeId), {
          status,
          updatedAt: serverTimestamp(),
        });
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, docPath);
      }
    },
    [firebaseUser, hasAdminCloudDoc, isActiveCloudStaff]
  );

  const isBootstrapAdmin = Boolean(
    firebaseUser?.emailVerified && (isRecognizedAdminEmail(firebaseUser.email) || hasAdminCloudDoc)
  );

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        authReady,
        firestoreConnected,
        isBootstrapAdmin,
        isActiveCloudStaff,
        cloudWishlist,
        cloudAddresses,
        cloudInquiries,
        loginWithGoogle,
        loginWithGoogleRedirect,
        logoutGoogle,
        toggleCloudWishlist,
        saveCloudAddress,
        removeCloudAddress,
        submitCloudInquiry,
        cloudCatalog,
        cloudCatalogLoaded,
        syncProductsToCloudCatalog,
        syncSingleProductToCloudCatalog,
        deleteProductsFromCloudCatalog,
        resetCloudStoreData,
        deductCatalogStockOnCheckout,
        cloudStaffAccounts,
        syncStaffAccountsToCloud,
        deleteStaffAccountsFromCloud,
        fetchStaffAccountFromCloudByEmail,
        syncOwnStaffAccountToCloud,
        fetchAdminAccountFromCloud,
        syncAdminAccountToCloud,
        deleteAdminAccountFromCloud,
        cloudStoreContact,
        syncStoreContactToCloud,
        cloudOrders,
        customerCloudOrders,
        syncOrderToCloud,
        reconcileOrdersToCloud,
        updateCloudOrderTracking,
        subscribeCloudOrderTracking,
        fetchCloudOrderTrackingOnce,
        cloudCategories,
        syncCategoriesToCloud,
        deleteCategoryFromCloud,
        cloudBrands,
        syncBrandsToCloud,
        cloudPayments,
        customerCloudPayments,
        syncPaymentToCloud,
        updateCloudPaymentStatus,
        cloudInventoryLogs,
        adjustCatalogStockInCloud,
        cloudOperatorInquiries,
        updateCloudInquiryStatus,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase() {
  const ctx = useContext(FirebaseContext);
  if (!ctx) throw new Error('useFirebase must be used inside FirebaseProvider');
  return ctx;
}
