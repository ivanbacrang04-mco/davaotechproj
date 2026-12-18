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

function isInEmbeddedFrame(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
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
      if (!isInEmbeddedFrame()) {
        try {
          sessionStorage.setItem(GOOGLE_REDIRECT_SYNC_KEY, '1');
        } catch {
          // ignore storage access issues
        }
        try {
          await signInWithRedirect(auth, googleProvider);
          // Hold briefly while the browser navigates away to Google OAuth;
          // if navigation is blocked by browser policies, surface instructions.
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 2500);
          });
        } catch {
          // fall through to clear actionable guidance
        }
        try {
          sessionStorage.removeItem(GOOGLE_REDIRECT_SYNC_KEY);
        } catch {
          // ignore
        }
      }
      throw new Error(
        'Pop-up sign-in was blocked by your browser. Click the pop-up blocked icon in your browser address bar to allow pop-ups for this site (or open the app in a new full browser tab) and click Connect Google Cloud Sync again.'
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
