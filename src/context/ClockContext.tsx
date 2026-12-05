import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

interface ClockContextValue {
  nowMs: number;
  serverOffsetMs: number;
  applyServerTimestampSample: (serverTimeMs: number) => void;
  resyncServerClock: () => Promise<number>;
}

const ClockContext = createContext<ClockContextValue>({
  nowMs: Date.now(),
  serverOffsetMs: 0,
  applyServerTimestampSample: () => {},
  resyncServerClock: async () => Date.now(),
});

/**
 * Provides ONE shared 1-second timer across the entire app, with optional
 * server clock offset correction and immediate resync on tab visibility/focus.
 */
export function ClockProvider({ children }: { children: React.ReactNode }) {
  const offsetRef = useRef(0);
  const lastHttpSyncAtRef = useRef(0);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const syncNow = useCallback(() => {
    setNowMs(Date.now() + offsetRef.current);
  }, []);

  const applyServerTimestampSample = useCallback((serverTimeMs: number) => {
    if (!Number.isFinite(serverTimeMs)) return;
    const rawOffset = Math.round(serverTimeMs - Date.now());
    // Ignore sub-second network variance; correct meaningful clock drift
    const nextOffset = Math.abs(rawOffset) >= 1500 ? rawOffset : 0;
    if (nextOffset !== offsetRef.current) {
      offsetRef.current = nextOffset;
      setServerOffsetMs(nextOffset);
      setNowMs(Date.now() + nextOffset);
    }
  }, []);

  const syncServerClockFromHttp = useCallback(async (force = false): Promise<number> => {
    if (typeof window === 'undefined') return Date.now() + offsetRef.current;
    const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && lastHttpSyncAtRef.current > 0 && perfNow - lastHttpSyncAtRef.current < 15000) {
      return Date.now() + offsetRef.current;
    }
    lastHttpSyncAtRef.current = perfNow;
    try {
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const res = await fetch(`${window.location.origin}/?clock=${Date.now()}`, {
        method: 'HEAD',
        cache: 'no-store',
      });
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dateHeader = res.headers.get('date');
      if (!dateHeader) return Date.now() + offsetRef.current;
      const parsedServerMs = Date.parse(dateHeader);
      if (!Number.isFinite(parsedServerMs)) return Date.now() + offsetRef.current;
      const estimatedServerMs = parsedServerMs + Math.round((t1 - t0) / 2);
      const rawOffset = Math.round(estimatedServerMs - Date.now());
      // HTTP Date has 1-second resolution; only adjust if device clock differs >= 2s
      const nextOffset = Math.abs(rawOffset) >= 2000 ? rawOffset : 0;
      if (nextOffset !== offsetRef.current) {
        offsetRef.current = nextOffset;
        setServerOffsetMs(nextOffset);
        setNowMs(Date.now() + nextOffset);
      }
      return Date.now() + nextOffset;
    } catch {
      // Offline or blocked; keep previous server offset
      return Date.now() + offsetRef.current;
    }
  }, []);

  const resyncServerClock = useCallback(() => syncServerClockFromHttp(true), [syncServerClockFromHttp]);

  // Measure initial server clock offset on load and periodically every 2 minutes
  useEffect(() => {
    void syncServerClockFromHttp(true);
    const refreshInterval = setInterval(() => {
      void syncServerClockFromHttp(false);
    }, 120000);
    return () => {
      clearInterval(refreshInterval);
    };
  }, [syncServerClockFromHttp]);

  // Single shared 1-second interval + immediate visibility/focus resync
  useEffect(() => {
    const interval = setInterval(syncNow, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
        void syncServerClockFromHttp(false);
      }
    };
    const onFocus = () => {
      syncNow();
      void syncServerClockFromHttp(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [syncNow, syncServerClockFromHttp]);

  return (
    <ClockContext.Provider
      value={{ nowMs, serverOffsetMs, applyServerTimestampSample, resyncServerClock }}
    >
      {children}
    </ClockContext.Provider>
  );
}

export function useSyncedClock() {
  return useContext(ClockContext);
}
