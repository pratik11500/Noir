import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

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
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export type CookieStatus = 'active' | 'standby' | 'failed' | 'disabled';

export interface PublicCookieRecord {
  id: string;
  ownerId: string;
  label: string;
  fingerprint: string;
  cookieCount: number;
  status: CookieStatus;
  enabled: boolean;
  priority: number;
  failCount: number;
  successCount: number;
  lastError: string;
  lastUsedAt: number;
  lastFailedAt: number;
  createdAt: number;
  updatedAt: number;
  autoSwitchedAt?: number;
}

export interface FirestoreCookieRecord extends PublicCookieRecord {
  cookieBase64: string;
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function signInAdminWithGoogle(): Promise<User> {
  const credential = await signInWithPopup(auth, googleProvider);
  return credential.user;
}

export async function signOutAdmin(): Promise<void> {
  await signOut(auth);
}

function toEpochMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as Timestamp).toMillis === 'function') {
    return (value as Timestamp).toMillis();
  }
  return fallback;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export async function loadFirestoreCookies(uid: string): Promise<FirestoreCookieRecord[]> {
  const path = 'yt_cookies';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    const results: FirestoreCookieRecord[] = [];
    const now = Date.now();

    snap.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.cookieBase64 !== 'string' || d.cookieBase64.length < 16) return;
      const status: CookieStatus =
        d.status === 'active' || d.status === 'standby' || d.status === 'failed' || d.status === 'disabled'
          ? d.status
          : 'standby';

      results.push({
        id: docSnap.id,
        ownerId: typeof d.ownerId === 'string' ? d.ownerId : uid,
        label: typeof d.label === 'string' ? d.label : 'YouTube Cookie',
        cookieBase64: d.cookieBase64,
        fingerprint: typeof d.fingerprint === 'string' ? d.fingerprint : '00000000',
        cookieCount: clampInt(Number(d.cookieCount || 1), 1, 10000),
        status,
        enabled: Boolean(d.enabled),
        priority: clampInt(Number(d.priority || 1), 0, 100000),
        failCount: clampInt(Number(d.failCount || 0), 0, 1000000),
        successCount: clampInt(Number(d.successCount || 0), 0, 1000000),
        lastError: typeof d.lastError === 'string' ? d.lastError.slice(0, 200) : '',
        lastUsedAt: clampInt(Number(d.lastUsedAt || 0), 0, Number.MAX_SAFE_INTEGER),
        lastFailedAt: clampInt(Number(d.lastFailedAt || 0), 0, Number.MAX_SAFE_INTEGER),
        createdAt: toEpochMs(d.createdAt, now),
        updatedAt: toEpochMs(d.updatedAt, now),
      });
    });

    return results.sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveFirestoreCookie(params: {
  uid: string;
  cookie: PublicCookieRecord;
  cookieBase64: string;
}): Promise<void> {
  const path = `yt_cookies/${params.cookie.id}`;
  try {
    const cleanLabel = (params.cookie.label || 'YouTube Cookie').trim().slice(0, 80) || 'YouTube Cookie';
    const cleanBase64 = params.cookieBase64.replace(/\s+/g, '').slice(0, 200000);
    const cleanFingerprint = /^[a-f0-9]{8,32}$/.test(params.cookie.fingerprint)
      ? params.cookie.fingerprint
      : '00000000';

    await setDoc(doc(db, 'yt_cookies', params.cookie.id), {
      ownerId: params.uid,
      label: cleanLabel,
      cookieBase64: cleanBase64,
      fingerprint: cleanFingerprint,
      cookieCount: clampInt(params.cookie.cookieCount, 1, 10000),
      status: params.cookie.status,
      enabled: Boolean(params.cookie.enabled),
      priority: clampInt(params.cookie.priority, 0, 100000),
      failCount: clampInt(params.cookie.failCount, 0, 1000000),
      successCount: clampInt(params.cookie.successCount, 0, 1000000),
      lastError: (params.cookie.lastError || '').slice(0, 200),
      lastUsedAt: clampInt(params.cookie.lastUsedAt, 0, Number.MAX_SAFE_INTEGER),
      lastFailedAt: clampInt(params.cookie.lastFailedAt, 0, Number.MAX_SAFE_INTEGER),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateFirestoreCookieStatus(cookie: PublicCookieRecord): Promise<void> {
  const path = `yt_cookies/${cookie.id}`;
  try {
    await updateDoc(doc(db, 'yt_cookies', cookie.id), {
      status: cookie.status,
      enabled: Boolean(cookie.enabled),
      failCount: clampInt(cookie.failCount, 0, 1000000),
      successCount: clampInt(cookie.successCount, 0, 1000000),
      lastError: (cookie.lastError || '').slice(0, 200),
      lastUsedAt: clampInt(cookie.lastUsedAt, 0, Number.MAX_SAFE_INTEGER),
      lastFailedAt: clampInt(cookie.lastFailedAt, 0, Number.MAX_SAFE_INTEGER),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteFirestoreCookie(cookieId: string): Promise<void> {
  const path = `yt_cookies/${cookieId}`;
  try {
    await deleteDoc(doc(db, 'yt_cookies', cookieId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
