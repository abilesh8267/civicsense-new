import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import bundledConfig from '../../firebase-applet-config.json';

function readEnvOverride(key: string, fallback: string): string {
  const val = (import.meta.env as Record<string, string | undefined>)[key];
  if (typeof val === 'string' && val.trim().length > 0 && !/^my_/i.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

const firebaseConfig = {
  projectId: readEnvOverride('VITE_FIREBASE_PROJECT_ID', bundledConfig.projectId),
  appId: readEnvOverride('VITE_FIREBASE_APP_ID', bundledConfig.appId),
  apiKey: readEnvOverride('VITE_FIREBASE_API_KEY', bundledConfig.apiKey),
  authDomain: readEnvOverride('VITE_FIREBASE_AUTH_DOMAIN', bundledConfig.authDomain),
  firestoreDatabaseId: readEnvOverride('VITE_FIREBASE_DATABASE_ID', bundledConfig.firestoreDatabaseId),
  storageBucket: readEnvOverride('VITE_FIREBASE_STORAGE_BUCKET', bundledConfig.storageBucket),
  messagingSenderId: readEnvOverride('VITE_FIREBASE_MESSAGING_SENDER_ID', bundledConfig.messagingSenderId),
};

if (!firebaseConfig.apiKey || !firebaseConfig.authDomain || !firebaseConfig.projectId) {
  throw new Error('Firebase configuration is incomplete. Check firebase-applet-config.json or VITE_FIREBASE_* variables.');
}

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId || '(default)');
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const persistenceReady: Promise<void> = setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback cleanly if browser blocks persistent local storage (e.g., strict private mode)
});

export const BOOTSTRAPPED_ADMIN_EMAIL = 'abilesh8267@gmail.com';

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

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const hostname = typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  if (code === 'auth/unauthorized-domain' || rawMessage.includes('auth/unauthorized-domain')) {
    return `Google Sign-In is blocked because "${hostname}" is not listed in Firebase Authorized Domains. Add "${hostname}" under Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/operation-not-allowed' || rawMessage.includes('auth/operation-not-allowed')) {
    return 'Google Sign-In is not enabled in Firebase Authentication. Enable the Google provider in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/popup-blocked' || rawMessage.includes('auth/popup-blocked')) {
    return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    rawMessage.includes('auth/popup-closed-by-user')
  ) {
    return 'Google Sign-In was closed before finishing. Please try again.';
  }
  if (code === 'auth/network-request-failed' || rawMessage.includes('auth/network-request-failed')) {
    return 'Network error while connecting to Google Sign-In. Please check your internet connection and retry.';
  }
  if (
    code === 'auth/invalid-api-key' ||
    code === 'auth/app-not-authorized' ||
    rawMessage.includes('auth/invalid-api-key')
  ) {
    return 'Firebase Authentication configuration is invalid for this app. Verify API key and project settings.';
  }
  if (code === 'auth/web-storage-unsupported' || rawMessage.includes('web-storage-unsupported')) {
    return 'Browser storage or third-party cookies are disabled, which prevents Google Sign-In. Enable cookies or use a standard browser window.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Google Sign-In is not supported in this embedded browser view. Open the link directly in Chrome or Safari and retry.';
  }

  // Avoid surfacing raw JSON strings from internal Firestore wrappers in the auth banner
  if (rawMessage.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: string };
      if (parsed.error) return parsed.error;
    } catch {
      // Keep original message below
    }
  }

  return rawMessage || 'Google Sign-In failed. Please try again.';
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

async function syncProfileSafely(user: User): Promise<void> {
  try {
    await ensureUserProfile(user);
  } catch (err) {
    // Keep the verified Google Auth session active even if Firestore profile sync fails transiently
    console.warn('User profile sync deferred:', err instanceof Error ? err.message : err);
  }
}

export async function processRedirectSignIn(): Promise<User | null> {
  try {
    await persistenceReady;
    const result = await getRedirectResult(auth);
    if (result?.user) {
      await syncProfileSafely(result.user);
      return result.user;
    }
    return null;
  } catch (error) {
    throw new Error(formatFirebaseAuthError(error));
  }
}

function isCrossOriginIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export async function signInWithGoogle(): Promise<User | null> {
  await persistenceReady;
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    await syncProfileSafely(cred.user);
    return cred.user;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';

    // Standalone mobile/desktop browsers with strict popup blocking can continue via redirect flow
    if (
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') &&
      !isCrossOriginIframe()
    ) {
      try {
        await signInWithRedirect(auth, googleProvider);
        return null;
      } catch (redirectError) {
        throw new Error(formatFirebaseAuthError(redirectError));
      }
    }

    throw new Error(formatFirebaseAuthError(error));
  }
}

export async function signOutUser() {
  await signOut(auth);
}

export async function ensureUserProfile(user: User) {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    const displayName = (user.displayName || user.email?.split('@')[0] || 'Citizen').slice(0, 120);
    const email = (user.email || 'user@civicsense.local').slice(0, 200);
    const photoURL = user.photoURL ? user.photoURL.slice(0, 500) : undefined;

    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        displayName,
        email,
        role: 'citizen',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (photoURL) payload.photoURL = photoURL;
      await setDoc(ref, payload);
    } else {
      const updatePayload: Record<string, unknown> = {
        displayName,
        updatedAt: serverTimestamp(),
      };
      if (photoURL) updatePayload.photoURL = photoURL;
      await setDoc(ref, updatePayload, { merge: true });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function checkIsUserAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  if (user.emailVerified && user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch (error) {
    console.warn('Admin status check fallback:', error instanceof Error ? error.message : error);
    return false;
  }
}
