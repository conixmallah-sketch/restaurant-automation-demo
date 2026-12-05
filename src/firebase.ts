import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  getAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

interface AppletFirebaseConfig {
  projectId?: string;
  appId?: string;
  apiKey?: string;
  authDomain?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

const rawConfig = (firebaseConfig ?? {}) as AppletFirebaseConfig;

export const isFirebaseConfigured = Boolean(
  rawConfig.apiKey &&
    rawConfig.projectId &&
    rawConfig.appId &&
    rawConfig.projectId !== 'remixed-project-id'
);

export const firebaseProjectId = rawConfig.projectId || '';

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
let persistencePromise: Promise<void> = Promise.resolve();

if (isFirebaseConfigured) {
  appInstance = initializeApp(rawConfig);
  authInstance = getAuth(appInstance);
  persistencePromise = setPersistence(authInstance, browserLocalPersistence).catch(() => {
    // Fallback cleanly in private browsing or restricted contexts
  });
  const dbId = rawConfig.firestoreDatabaseId || '(default)';
  try {
    dbInstance = initializeFirestore(
      appInstance,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      dbId
    );
  } catch {
    dbInstance = getFirestore(appInstance, dbId);
  }

  if (import.meta.env?.VITE_USE_FIREBASE_EMULATORS === 'true') {
    try {
      connectAuthEmulator(authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
      connectFirestoreEmulator(dbInstance, '127.0.0.1', 8080);
    } catch {
      // Ignore if already connected
    }
  }
}

export const authPersistenceReady = persistencePromise;

export const app = appInstance as FirebaseApp;
export const auth = authInstance as Auth;
export const db = dbInstance as Firestore;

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
    isAnonymous?: boolean | null;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = authInstance?.currentUser ?? null;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
    },
  };
  if (import.meta.env?.DEV) {
    console.error('Firestore Error:', JSON.stringify(errInfo));
  }
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  if (!dbInstance) return false;
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
    return true;
  } catch {
    return false;
  }
}
