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

  useEffect(() => {
    void testConnection().then(setFirestoreConnected);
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
      return;
    }

    const uid = firebaseUser.uid;
    const wishlistPath = `users/${uid}/wishlist`;
    const addressesPath = `users/${uid}/addresses`;
    const inquiriesPath = 'inquiries';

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

    return () => {
      unsubWishlist();
      unsubAddresses();
      unsubInquiries();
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
