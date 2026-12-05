import { useEffect } from 'react';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

type WakeLockProvider = {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
};

/**
 * Keeps the screen awake on Kitchen and Owner screens while visible.
 * Re-acquires automatically on visibilitychange and fails silently if unsupported.
 */
export function useWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined') return;
    const wakeLock = (navigator as unknown as { wakeLock?: WakeLockProvider }).wakeLock;
    if (!wakeLock || typeof wakeLock.request !== 'function') return;

    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        if (sentinel && !sentinel.released) return;
        const lock = await wakeLock.request('screen');
        if (cancelled) {
          await lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
      } catch {
        // Silently ignore unsupported contexts, battery saver, or iframe policies
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [enabled]);
}
