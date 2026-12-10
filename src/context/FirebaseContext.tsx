import React, { Component, createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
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
import type { AdminStaffVaultEntry } from '../lib/staffVault.ts';
import type { Product } from '../shared/types.ts';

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

export interface CloudStoreContact {
  settingId: string;
  storeName: string;
  storeEmail: string;
  storePhone: string;
  storeAddress: string;
  facebookUrl: string;
  messengerUrl: string;
}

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
  syncProductsToCloudCatalog: (products: Product[]) => Promise<number>;
  cloudStaffAccounts: CloudStaffAccount[];
  syncStaffAccountsToCloud: (records: AdminStaffVaultEntry[]) => Promise<number>;
  deleteStaffAccountsFromCloud: (staffKeys: string[]) => Promise<void>;
  cloudStoreContact: CloudStoreContact | null;
  syncStoreContactToCloud: (input: {
    storeName: string;
    storeEmail: string;
    storePhone: string;
    storeAddress: string;
    facebookUrl: string;
    messengerUrl: string;
  }) => Promise<boolean>;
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
        const data = snap.data() as Partial<CloudStoreContact>;
        setCloudStoreContact({
          settingId: 'public',
          storeName: String(data.storeName || ''),
          storeEmail: String(data.storeEmail || ''),
          storePhone: String(data.storePhone || ''),
          storeAddress: String(data.storeAddress || ''),
          facebookUrl: String(data.facebookUrl || ''),
          messengerUrl: String(data.messengerUrl || ''),
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, 'storeSettings/public');
      }
    );
    return () => unsub();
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
    const isVerifiedBootstrap = firebaseUser.email === 'ivanbacrang04@gmail.com';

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

  const syncProductsToCloudCatalog = useCallback(
    async (products: Product[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified) {
        throw new Error('Verified Google administrator sign-in required.');
      }
      let synced = 0;
      for (const product of products) {
        const productId = sanitizeBlueprintId(String(product.id), BLUEPRINT_LIMITS.productIdMax);
        const docPath = `storeCatalog/${productId}`;
        try {
          await setDoc(doc(db, 'storeCatalog', productId), {
            productId,
            sku: sanitizeBlueprintString(product.sku, BLUEPRINT_LIMITS.skuMax) || `SKU-${productId}`,
            name: sanitizeBlueprintString(product.name, BLUEPRINT_LIMITS.productNameMax),
            slug: sanitizeBlueprintString(product.slug, BLUEPRINT_LIMITS.productNameMax),
            categoryName: sanitizeBlueprintString(product.category_name, BLUEPRINT_LIMITS.categoryMax),
            brandName: sanitizeBlueprintString(product.brand_name, BLUEPRINT_LIMITS.brandMax),
            priceCentavos: Math.max(0, Math.round(product.sale_price_centavos ?? product.price_centavos)),
            stockQty: Math.max(0, Math.round(product.stock_qty)),
            status: product.status,
            updatedAt: serverTimestamp(),
          });
          synced += 1;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, docPath);
        }
      }
      return synced;
    },
    [firebaseUser]
  );

  const syncStaffAccountsToCloud = useCallback(
    async (records: AdminStaffVaultEntry[]): Promise<number> => {
      if (!firebaseUser || !firebaseUser.emailVerified || firebaseUser.email !== 'ivanbacrang04@gmail.com') {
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
      if (!firebaseUser || !firebaseUser.emailVerified || firebaseUser.email !== 'ivanbacrang04@gmail.com') {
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

  const syncStoreContactToCloud = useCallback(
    async (input: {
      storeName: string;
      storeEmail: string;
      storePhone: string;
      storeAddress: string;
      facebookUrl: string;
      messengerUrl: string;
    }): Promise<boolean> => {
      if (!firebaseUser || !firebaseUser.emailVerified || firebaseUser.email !== 'ivanbacrang04@gmail.com') {
        return false;
      }
      const normalizeHttpUrl = (raw: string) => {
        const clean = sanitizeBlueprintString(raw, BLUEPRINT_LIMITS.socialUrlMax);
        return /^https?:\/\/.+/i.test(clean) ? clean : '';
      };
      const storeName = sanitizeBlueprintString(input.storeName, BLUEPRINT_LIMITS.storeNameMax);
      const storeEmail = sanitizeBlueprintString(input.storeEmail, BLUEPRINT_LIMITS.emailMax);
      const storePhone = sanitizeBlueprintString(input.storePhone, BLUEPRINT_LIMITS.phoneMax);
      const storeAddress = sanitizeBlueprintString(input.storeAddress, BLUEPRINT_LIMITS.storeAddressMax);
      const facebookUrl = normalizeHttpUrl(input.facebookUrl);
      const messengerUrl = normalizeHttpUrl(input.messengerUrl);

      const docPath = 'storeSettings/public';
      const ref = doc(db, 'storeSettings', 'public');
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) {
          const existingData = snap.data() as Partial<CloudStoreContact>;
          if (
            existingData.storeName === storeName &&
            existingData.storeEmail === storeEmail &&
            existingData.storePhone === storePhone &&
            existingData.storeAddress === storeAddress &&
            existingData.facebookUrl === facebookUrl &&
            existingData.messengerUrl === messengerUrl
          ) {
            return true;
          }
          await updateDoc(ref, {
            storeName,
            storeEmail,
            storePhone,
            storeAddress,
            facebookUrl,
            messengerUrl,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(ref, {
            settingId: 'public',
            storeName,
            storeEmail,
            storePhone,
            storeAddress,
            facebookUrl,
            messengerUrl,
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

  const isBootstrapAdmin = Boolean(
    firebaseUser?.emailVerified && firebaseUser.email === 'ivanbacrang04@gmail.com'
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
        syncProductsToCloudCatalog,
        cloudStaffAccounts,
        syncStaffAccountsToCloud,
        deleteStaffAccountsFromCloud,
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
