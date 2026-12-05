import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, authPersistenceReady, db, isFirebaseConfigured } from '../firebase';
import type { StaffRole } from '../types';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  staffRole: StaffRole | null;
  staffLoading: boolean;
  staffErrorCode: string | null;
  anonLoading: boolean;
  anonError: string | null;
  ensureAnonymousCustomer: () => Promise<User | null>;
  signInStaff: (email: string, password: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  refreshStaffRole: () => Promise<StaffRole | null>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  authReady: false,
  staffRole: null,
  staffLoading: false,
  staffErrorCode: null,
  anonLoading: false,
  anonError: null,
  ensureAnonymousCustomer: async () => null,
  signInStaff: async () => {},
  signOutUser: async () => {},
  refreshStaffRole: async () => null,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [staffRole, setStaffRole] = useState<StaffRole | null>(null);
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffErrorCode, setStaffErrorCode] = useState<string | null>(null);
  const [anonLoading, setAnonLoading] = useState(false);
  const [anonError, setAnonError] = useState<string | null>(null);

  const anonPromiseRef = useRef<Promise<User | null> | null>(null);

  const loadStaffDoc = useCallback(async (uid: string): Promise<StaffRole | null> => {
    if (!isFirebaseConfigured || !db) return null;
    setStaffLoading(true);
    setStaffErrorCode(null);
    try {
      const snap = await getDoc(doc(db, 'staff', uid));
      if (snap.exists()) {
        const data = snap.data();
        const role = data?.role;
        if (role === 'owner' || role === 'kitchen') {
          setStaffRole(role);
          return role;
        }
      }
      setStaffRole(null);
      return null;
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : err instanceof Error
          ? err.message
          : 'unknown-error';
      setStaffErrorCode(code);
      setStaffRole(null);
      return null;
    } finally {
      setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      return;
    }

    let cancelled = false;
    let unsub: (() => void) | undefined;

    void authPersistenceReady.then(() => {
      if (cancelled) return;
      unsub = onAuthStateChanged(auth, async (nextUser) => {
        setUser(nextUser);
        if (nextUser) {
          setAnonError(null);
        }
        if (nextUser && !nextUser.isAnonymous) {
          await loadStaffDoc(nextUser.uid);
        } else {
          setStaffRole(null);
          setStaffErrorCode(null);
          setStaffLoading(false);
        }
        setAuthReady(true);
      });
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [loadStaffDoc]);

  const ensureAnonymousCustomer = useCallback(async (): Promise<User | null> => {
    if (!isFirebaseConfigured || !auth) return null;
    if (anonPromiseRef.current) {
      return anonPromiseRef.current;
    }

    const run = (async (): Promise<User | null> => {
      setAnonLoading(true);
      try {
        await authPersistenceReady;
        if (auth.currentUser) {
          setAnonError(null);
          return auth.currentUser;
        }
        setAnonError(null);
        const cred = await signInAnonymously(auth);
        setUser(cred.user);
        return cred.user;
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Could not initialize guest session.';
        setAnonError(msg);
        return null;
      } finally {
        setAnonLoading(false);
        anonPromiseRef.current = null;
      }
    })();

    anonPromiseRef.current = run;
    return run;
  }, []);

  const signInStaff = useCallback(async (email: string, password: string) => {
    if (!isFirebaseConfigured || !auth) {
      throw new Error('Firebase is not configured.');
    }
    await authPersistenceReady;
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    await loadStaffDoc(cred.user.uid);
  }, [loadStaffDoc]);

  const signOutUser = useCallback(async () => {
    if (!isFirebaseConfigured || !auth) return;
    try {
      window.localStorage.removeItem('tableorder_payment_due_since_v1');
    } catch {
      // Ignore storage failures
    }
    await signOut(auth);
    setStaffRole(null);
    setStaffErrorCode(null);
  }, []);

  const refreshStaffRole = useCallback(async () => {
    if (!user || user.isAnonymous) return null;
    return loadStaffDoc(user.uid);
  }, [user, loadStaffDoc]);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        staffRole,
        staffLoading,
        staffErrorCode,
        anonLoading,
        anonError,
        ensureAnonymousCustomer,
        signInStaff,
        signOutUser,
        refreshStaffRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
