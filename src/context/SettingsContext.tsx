import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../firebase';
import { useAuth } from './AuthContext';
import { mergeSettingsDocuments } from '../lib/settingsSplit';
import {
  DEFAULT_GUEST_WIFI_SETTINGS,
  DEFAULT_OPS_SETTINGS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_SETTINGS,
  type GuestWifiSettings,
  type OpsSettings,
  type PublicSettings,
  type RestaurantSettings,
} from '../types';
import { useDynamicBranding } from '../hooks/useDynamicBranding';

interface SettingsContextValue {
  settings: RestaurantSettings;
  publicRestaurantName: string;
  settingsLoading: boolean;
  settingsError: string | null;
}

const SettingsContext = createContext<SettingsContextValue>({
  settings: DEFAULT_SETTINGS,
  publicRestaurantName: '',
  settingsLoading: true,
  settingsError: null,
});

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const { user, authReady, staffRole } = useAuth();

  const [publicPart, setPublicPart] = useState<Partial<PublicSettings> | null>(null);
  const [wifiPart, setWifiPart] = useState<Partial<GuestWifiSettings> | null>(null);
  const [opsPart, setOpsPart] = useState<Partial<OpsSettings> | null>(null);
  const [legacyFallback, setLegacyFallback] = useState<Partial<RestaurantSettings> | null>(null);
  const [hasWifiGrant, setHasWifiGrant] = useState(false);

  const [publicLoaded, setPublicLoaded] = useState(!isFirebaseConfigured);
  const [opsLoaded, setOpsLoaded] = useState(!isFirebaseConfigured);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // 1. Public settings listener (everyone: customers, kitchen, owner)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) {
      setPublicLoaded(true);
      return;
    }

    const ref = doc(db, 'settings', 'public');
    const unsub = onSnapshot(
      ref,
      (snap) => {
        setPublicPart(snap.exists() ? (snap.data() as Partial<PublicSettings>) : null);
        setSettingsError(null);
        setPublicLoaded(true);
      },
      (err) => {
        setPublicLoaded(true);
        setSettingsError(err.message);
        try {
          handleFirestoreError(err, OperationType.GET, 'settings/public');
        } catch {
          // Keep resilient with defaults
        }
      }
    );

    return () => unsub();
  }, []);

  // 2. Owner-only settings/ops + legacy settings/main read fallback (never read by guests or kitchen)
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !authReady) return;
    if (staffRole !== 'owner') {
      setOpsPart(null);
      setLegacyFallback(null);
      setOpsLoaded(true);
      return;
    }

    setOpsLoaded(false);
    const opsRef = doc(db, 'settings', 'ops');
    const unsubOps = onSnapshot(
      opsRef,
      (snap) => {
        setOpsPart(snap.exists() ? (snap.data() as Partial<OpsSettings>) : DEFAULT_OPS_SETTINGS);
        setOpsLoaded(true);
      },
      (err) => {
        setOpsLoaded(true);
        try {
          handleFirestoreError(err, OperationType.GET, 'settings/ops');
        } catch {
          // Logged
        }
      }
    );

    let cancelled = false;
    void (async () => {
      try {
        const legacySnap = await getDoc(doc(db, 'settings', 'main'));
        if (!cancelled && legacySnap.exists()) {
          setLegacyFallback(legacySnap.data() as Partial<RestaurantSettings>);
        }
      } catch {
        // Legacy doc may not exist; non-blocking
      }
    })();

    return () => {
      cancelled = true;
      unsubOps();
    };
  }, [authReady, staffRole]);

  // 3. Guest WiFi entitlement listener (only non-staff signed-in guests check their own wifiGrants/{uid})
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !authReady || !user?.uid || staffRole) {
      setHasWifiGrant(false);
      return;
    }

    const grantRef = doc(db, 'wifiGrants', user.uid);
    const unsub = onSnapshot(
      grantRef,
      (snap) => {
        const data = snap.exists() ? snap.data() : null;
        setHasWifiGrant(Boolean(data && typeof data.orderId === 'string' && data.orderId));
      },
      () => {
        setHasWifiGrant(false);
      }
    );

    return () => unsub();
  }, [authReady, user?.uid, staffRole]);

  // 4. Guest WiFi credentials listener (ONLY subscribed for owner or entitled dining guest)
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !authReady) return;
    const canReadWifi = staffRole === 'owner' || (!staffRole && hasWifiGrant);
    if (!canReadWifi) {
      setWifiPart(DEFAULT_GUEST_WIFI_SETTINGS);
      return;
    }

    const wifiRef = doc(db, 'settings', 'guestWifi');
    const unsub = onSnapshot(
      wifiRef,
      (snap) => {
        setWifiPart(
          snap.exists()
            ? (snap.data() as Partial<GuestWifiSettings>)
            : DEFAULT_GUEST_WIFI_SETTINGS
        );
      },
      () => {
        // Order paid or entitlement revoked: clear WiFi credentials cleanly
        setWifiPart(DEFAULT_GUEST_WIFI_SETTINGS);
      }
    );

    return () => unsub();
  }, [authReady, staffRole, hasWifiGrant]);

  const settings = useMemo(() => {
    const effectivePublic =
      publicPart ?? (staffRole === 'owner' && legacyFallback ? legacyFallback : DEFAULT_PUBLIC_SETTINGS);
    const effectiveWifi =
      wifiPart && (wifiPart.wifiName || wifiPart.wifiPass)
        ? wifiPart
        : staffRole === 'owner' && legacyFallback && !publicPart
        ? { wifiName: legacyFallback.wifiName ?? '', wifiPass: legacyFallback.wifiPass ?? '' }
        : wifiPart;
    const effectiveOps =
      opsPart ??
      (staffRole === 'owner' && legacyFallback
        ? { retentionDays: legacyFallback.retentionDays }
        : DEFAULT_OPS_SETTINGS);

    return mergeSettingsDocuments(effectivePublic, effectiveWifi, effectiveOps);
  }, [publicPart, wifiPart, opsPart, legacyFallback, staffRole]);

  useDynamicBranding(settings);

  const publicRestaurantName = (publicPart?.name ?? '').trim();

  const settingsLoading = !publicLoaded || (staffRole === 'owner' && !opsLoaded);

  return (
    <SettingsContext.Provider value={{ settings, publicRestaurantName, settingsLoading, settingsError }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  return useContext(SettingsContext);
}
