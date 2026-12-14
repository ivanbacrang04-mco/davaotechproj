import React, { Component, createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  BLUEPRINT_LIMITS,
  db,
  handleFirestoreError,
  OperationType,
  sanitizeBlueprintId,
  sanitizeBlueprintString,
  signInWithGoogle,
  signOutFirebase,
  testConnection,
} from '../lib/firebase.ts';
import { deriveStaffDocKey, type AdminStaffVaultEntry } from '../lib/staffVault.ts';
import { getAdminVault, findAdminSelfSnapshot } from '../lib/adminVault.ts';
import {
  deriveProductDocId,
  normalizeWebUrlClient,
  type AdminCatalogVaultEntry,
} from '../lib/storeVault.ts';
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
}

export type CloudCatalogInput = Product | AdminCatalogVaultEntry | Record<string, unknown>;

interface FirebaseContextValue {
  firebaseUser: User | null;
  authReady: boolean;
  firestoreConnected: boolean | null;
  isBootstrapAdmin: boolean;
  cloudWishlist: CloudWishlistItem[];
  cloudAddresses: CloudSavedAddress[];
  cloudInquiries: CloudSupportInquiry[];
  loginWithGoogle: () => Promise<User>;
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
  syncProductsToCloudCatalog: (products: CloudCatalogInput[]) => Promise<number>;
  syncSingleProductToCloudCatalog: (product: CloudCatalogInput) => Promise<boolean>;
  deleteProductsFromCloudCatalog: (productIds: string[]) => Promise<void>;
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
    const isVerifiedBootstrap = Boolean(
      firebaseUser?.emailVerified && isRecognizedAdminEmail(firebaseUser.email)
    );
    const catalogQuery = isVerifiedBootstrap
      ? collection(db, 'storeCatalog')
      : query(collection(db, 'storeCatalog'), where('status', '==', 'Active'));

    const unsub = onSnapshot(
      catalogQuery,
      (snap) => {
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
            };
          })
        );
      },
      (error) => {
        console.warn('Store catalog cloud listener warning:', error);
      }
    );
    return () => unsub();
  }, [firebaseUser]);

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
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
      if (u && u.emailVerified) {
        void ensureProfileDocuments(u).catch(() => {});
      } else {
        setCloudWishlist([]);
        setCloudAddresses([]);
        setCloudInquiries([]);
      }
    });
    return () => unsub();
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
    const wishlistPath = `users/${uid}/wishlist`;
    const addressesPath = `users/${uid}/addresses`;
    const inquiriesPath = 'inquiries';
    const isVerifiedBootstrap = isRecognizedAdminEmail(firebaseUser.email);

    const unsubWishlist = onSnapshot(
      query(collection(db, 'users', uid, 'wishlist'), where('uid', '==', uid)),
      (snap) => {
        setCloudWishlist(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudWishlistItem, 'id'>),
          }))
        );
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, wishlistPath);
      }
    );

    const unsubAddresses = onSnapshot(
      query(collection(db, 'users', uid, 'addresses'), where('uid', '==', uid)),
      (snap) => {
        setCloudAddresses(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudSavedAddress, 'id'>),
          }))
        );
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, addressesPath);
      }
    );

    const unsubInquiries = onSnapshot(
      query(collection(db, 'inquiries'), where('authorId', '==', uid)),
      (snap) => {
        setCloudInquiries(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CloudSupportInquiry, 'id'>),
          }))
        );
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, inquiriesPath);
      }
    );

    let unsubStaff: (() => void) | null = null;
    if (isVerifiedBootstrap) {
      unsubStaff = onSnapshot(
        collection(db, 'staffAccounts'),
        (snap) => {
          setCloudStaffAccounts(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CloudStaffAccount, 'id'>),
            }))
          );
        },
        (error) => {
          handleFirestoreError(error, OperationType.LIST, 'staffAccounts');
        }
      );
    } else {
      setCloudStaffAccounts([]);
    }

    return () => {
      unsubWishlist();
      unsubAddresses();
      unsubInquiries();
      if (unsubStaff) unsubStaff();
    };
  }, [authReady, firebaseUser]);

  const loginWithGoogle = useCallback(async () => {
    const u = await signInWithGoogle();
    if (u.emailVerified) {
      await ensureProfileDocuments(u);
    }
    return u;
  }, [ensureProfileDocuments]);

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

  const syncSingleProductToCloudCatalog = useCallback(
    async (rawProduct: CloudCatalogInput): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
        return false;
      }
      const payload = buildCatalogPayload(rawProduct);
      const docPath = `storeCatalog/${payload.productId}`;
      try {
        await setDoc(doc(db, 'storeCatalog', payload.productId), payload);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser, buildCatalogPayload]
  );

  const syncProductsToCloudCatalog = useCallback(
    async (products: CloudCatalogInput[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
        throw new Error('Verified Store Admin Google sign-in required.');
      }
      let synced = 0;
      for (const product of products) {
        const payload = buildCatalogPayload(product);
        const docPath = `storeCatalog/${payload.productId}`;
        try {
          await setDoc(doc(db, 'storeCatalog', payload.productId), payload);
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser, buildCatalogPayload]
  );

  const deleteProductsFromCloudCatalog = useCallback(
    async (productIds: string[]): Promise<void> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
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
    [firebaseUser]
  );

  const syncStaffAccountsToCloud = useCallback(
    async (records: AdminStaffVaultEntry[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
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
          if (snap.exists()) {
            const existingData = snap.data() as Partial<CloudStaffAccount>;
            if (
              existingData.fullName === fullName &&
              existingData.username === username &&
              existingData.email === email &&
              existingData.role === rec.role &&
              existingData.status === rec.status &&
              existingData.credentialToken === credentialToken
            ) {
              continue;
            }
            await updateDoc(ref, {
              fullName,
              username,
              email,
              role: rec.role,
              status: rec.status,
              credentialToken,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(ref, {
              staffKey,
              fullName,
              username,
              email,
              role: rec.role,
              status: rec.status,
              credentialToken,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser]
  );

  const deleteStaffAccountsFromCloud = useCallback(
    async (staffKeys: string[]): Promise<void> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
        return;
      }
      for (const rawKey of staffKeys) {
        const staffKey = sanitizeBlueprintId(rawKey, BLUEPRINT_LIMITS.uidMax);
        if (!staffKey) continue;
        const docPath = `staffAccounts/${staffKey}`;
        try {
          await deleteDoc(doc(db, 'staffAccounts', staffKey));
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

      try {
        const q = query(collection(db, 'staffAccounts'), where('email', '==', email));
        const existingSnap = await getDocs(q);
        if (!existingSnap.empty) {
          const existingDoc = existingSnap.docs[0];
          const existingData = existingDoc.data() as Partial<CloudStaffAccount>;
          if (existingData.status === 'suspended') {
            return false;
          }
          if (existingData.fullName === fullName && existingData.credentialToken === credentialToken) {
            return true;
          }
          await updateDoc(existingDoc.ref, {
            fullName,
            credentialToken,
            updatedAt: serverTimestamp(),
          });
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
      if (!activeUser || !activeUser.emailVerified || !isRecognizedAdminEmail(activeUser.email)) {
        return null;
      }
      const uid = sanitizeBlueprintId(activeUser.uid, BLUEPRINT_LIMITS.uidMax);
      try {
        const snap = await getDoc(doc(db, 'admins', uid));
        if (!snap.exists()) return null;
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
      if (!activeUser || !activeUser.emailVerified || !activeUser.email || !isRecognizedAdminEmail(activeUser.email)) {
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
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser]
  );

  const deleteAdminAccountFromCloud = useCallback(
    async (userOverride?: User): Promise<boolean> => {
      const activeUser = userOverride || firebaseUser;
      if (!activeUser || !activeUser.emailVerified || !isRecognizedAdminEmail(activeUser.email)) {
        return false;
      }
      const uid = sanitizeBlueprintId(activeUser.uid, BLUEPRINT_LIMITS.uidMax);
      const docPath = `admins/${uid}`;
      try {
        await deleteDoc(doc(db, 'admins', uid));
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, docPath);
      }
    },
    [firebaseUser]
  );

  const syncStoreContactToCloud = useCallback(
    async (rawInput: Record<string, unknown>): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified || !isRecognizedAdminEmail(firebaseUser.email)) {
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
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, docPath);
      }
    },
    [firebaseUser]
  );

  const isBootstrapAdmin = Boolean(
    firebaseUser?.emailVerified && isRecognizedAdminEmail(firebaseUser.email)
  );

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        authReady,
        firestoreConnected,
        isBootstrapAdmin,
        cloudWishlist,
        cloudAddresses,
        cloudInquiries,
        loginWithGoogle,
        logoutGoogle,
        toggleCloudWishlist,
        saveCloudAddress,
        removeCloudAddress,
        submitCloudInquiry,
        cloudCatalog,
        syncProductsToCloudCatalog,
        syncSingleProductToCloudCatalog,
        deleteProductsFromCloudCatalog,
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
