import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

interface ClockContextValue {
  nowMs: number;
  serverOffsetMs: number;
  applyServerTimestampSample: (serverTimeMs: number) => void;
}

const ClockContext = createContext<ClockContextValue>({
  nowMs: Date.now(),
  serverOffsetMs: 0,
  applyServerTimestampSample: () => {},
});

/**
 * Provides ONE shared 1-second timer across the entire app, with optional
 * server clock offset correction and immediate resync on tab visibility/focus.
 */
export function ClockProvider({ children }: { children: React.ReactNode }) {
  const offsetRef = useRef(0);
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

  // Measure initial server clock offset once on load via same-origin HTTP Date header
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const t0 = performance.now();
        const res = await fetch(`${window.location.origin}/?clock=${Date.now()}`, {
          method: 'HEAD',
          cache: 'no-store',
        });
        const t1 = performance.now();
        const dateHeader = res.headers.get('date');
        if (!dateHeader || cancelled) return;
        const parsedServerMs = Date.parse(dateHeader);
        if (!Number.isFinite(parsedServerMs)) return;
        const estimatedServerMs = parsedServerMs + Math.round((t1 - t0) / 2);
        const rawOffset = Math.round(estimatedServerMs - Date.now());
        // HTTP Date has 1-second resolution; only adjust if device clock differs >= 2s
        if (Math.abs(rawOffset) >= 2000) {
          offsetRef.current = rawOffset;
          setServerOffsetMs(rawOffset);
          setNowMs(Date.now() + rawOffset);
        }
      } catch {
        // Offline or blocked; gracefully keep device time (offset 0)
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Single shared 1-second interval + immediate visibility/focus resync
  useEffect(() => {
    const interval = setInterval(syncNow, 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncNow);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncNow);
    };
  }, [syncNow]);

  return (
    <ClockContext.Provider value={{ nowMs, serverOffsetMs, applyServerTimestampSample }}>
      {children}
    </ClockContext.Provider>
  );
}

export function useSyncedClock() {
  return useContext(ClockContext);
}
