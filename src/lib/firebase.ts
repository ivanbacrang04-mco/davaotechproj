import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const GOOGLE_REDIRECT_SYNC_KEY = 'dtb_google_redirect_sync';

export function isGoogleAuthInEmbeddedFrame(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export class GooglePopupBlockedError extends Error {
  readonly inFrame: boolean;
  constructor(message: string, inFrame: boolean) {
    super(message);
    this.name = 'GooglePopupBlockedError';
    this.inFrame = inFrame;
  }
}

export function markGoogleRedirectPending(pending: boolean): void {
  try {
    if (pending) {
      sessionStorage.setItem(GOOGLE_REDIRECT_SYNC_KEY, '1');
      localStorage.setItem(GOOGLE_REDIRECT_SYNC_KEY, '1');
    } else {
      sessionStorage.removeItem(GOOGLE_REDIRECT_SYNC_KEY);
      localStorage.removeItem(GOOGLE_REDIRECT_SYNC_KEY);
    }
  } catch {
    // ignore storage access issues
  }
}

export function hasGoogleRedirectPending(): boolean {
  try {
    return (
      sessionStorage.getItem(GOOGLE_REDIRECT_SYNC_KEY) === '1' ||
      localStorage.getItem(GOOGLE_REDIRECT_SYNC_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

export async function consumeGoogleRedirectResult(): Promise<User | null> {
  try {
    const result = await getRedirectResult(auth);
    return result?.user ?? null;
  } catch (err) {
    console.warn('Google redirect sign-in check warning:', err);
    return null;
  }
}

export async function signInWithGoogleRedirect(): Promise<void> {
  if (isGoogleAuthInEmbeddedFrame()) {
    throw new GooglePopupBlockedError(
      'Google sign-in cannot redirect inside the embedded preview frame. Open the app in a new full browser tab first, then click Connect Cloud DB.',
      true
    );
  }
  markGoogleRedirectPending(true);
  try {
    await signInWithRedirect(auth, googleProvider);
  } catch (err: unknown) {
    markGoogleRedirectPending(false);
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
      );
    }
    throw err;
  }
}

export async function signInWithGoogle(): Promise<User> {
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  } catch (err: unknown) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const msg = err instanceof Error ? err.message : String(err || '');
    const lowerMsg = msg.toLowerCase();

    if (code === 'auth/popup-blocked' || lowerMsg.includes('popup-blocked')) {
      if (!isGoogleAuthInEmbeddedFrame()) {
        markGoogleRedirectPending(true);
        try {
          await signInWithRedirect(auth, googleProvider);
          // Page is navigating away to Google OAuth — do not throw a premature error
          return await new Promise<User>(() => {});
        } catch (redirectErr: unknown) {
          markGoogleRedirectPending(false);
          const rCode =
            redirectErr && typeof redirectErr === 'object' && 'code' in redirectErr
              ? String((redirectErr as { code?: unknown }).code || '')
              : '';
          if (rCode === 'auth/unauthorized-domain') {
            const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
            throw new Error(
              `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
            );
          }
          const rMsg = redirectErr instanceof Error ? redirectErr.message : '';
          throw new GooglePopupBlockedError(
            rMsg
              ? `Pop-up sign-in was blocked and redirect could not start (${rMsg}). Use the button below to try Full-Page Sign-In or allow pop-ups.`
              : 'Pop-up sign-in was blocked. Click "Use Full-Page Sign-In" below to sign in without pop-ups.',
            false
          );
        }
      }
      throw new GooglePopupBlockedError(
        'Pop-up sign-in was blocked inside this preview frame. Click "Open in New Tab" below, then click Connect Cloud DB.',
        true
      );
    }

    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Google sign-in pop-up was closed before completing. Please try again.');
    }

    if (code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
      );
    }

    throw err;
  }
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

// Defensive boundary constants synchronized with firebase-blueprint.json
export const BLUEPRINT_LIMITS = {
  idPattern: /^[a-zA-Z0-9_-]+$/,
  uidMax: 128,
  productIdMax: 64,
  displayNameMax: 120,
  photoUrlMax: 500,
  emailMax: 160,
  phoneMax: 40,
  productNameMax: 180,
  skuMax: 64,
  labelMax: 40,
  recipientNameMax: 120,
  streetAddressMax: 240,
  cityMax: 80,
  provinceMax: 80,
  postalCodeMax: 20,
  subjectMax: 160,
  messageMax: 2000,
  categoryMax: 100,
  brandMax: 100,
  fullNameMax: 120,
  usernameMax: 40,
  credentialTokenMax: 1200,
  storeNameMax: 120,
  storeTaglineMax: 240,
  storeAddressMax: 1000,
  socialUrlMax: 600,
  qrUrlMax: 450000,
  instructionsMax: 600,
  accountNameMax: 120,
  accountNumberMax: 60,
  categoryIdsCsvMax: 200,
  catalogCategoryMax: 240,
  modelMax: 120,
  descriptionMax: 2000,
  warrantyMax: 200,
  catalogImageUrlMax: 500000,
  orderNumberMax: 64,
  landmarkMax: 200,
  orderNotesMax: 600,
  itemsSummaryMax: 500,
  itemsJsonMax: 12000,
  shippingAddressMax: 300,
  carrierMax: 80,
  trackingNumberMax: 120,
  estimatedDeliveryMax: 80,
  riderStatusMax: 120,
  riderNameMax: 120,
  cityProvinceLabelMax: 140,
  isoTimestampMax: 60,
  parentGroupMax: 60,
  slugMax: 100,
  countryMax: 80,
  paymentIdMax: 64,
  transactionRefMax: 80,
  providerMax: 60,
  checkoutSessionIdMax: 120,
  rawMetadataJsonMax: 2000,
  paymentMethodMax: 60,
  logIdMax: 64,
  reasonMax: 300,
} as const;

export function sanitizeBlueprintString(raw: string, maxLen: number): string {
  return String(raw || '').trim().slice(0, maxLen);
}

export function sanitizeBlueprintId(raw: string, maxLen = 128): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, maxLen);
}

export function deriveEmailKey(email: string): string {
  return sanitizeBlueprintId(String(email || '').trim().toLowerCase(), 128);
}

export const firebaseProjectInfo = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId,
};
