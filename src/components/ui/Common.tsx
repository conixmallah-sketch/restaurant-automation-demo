import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Download, Moon, Sun, WifiOff, X, AlertTriangle, RefreshCw } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { getInitials, isValidImageSrc } from '../../lib/utils';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { APPLE_EASE, APPLE_SHEET_SPRING } from './MotionPrimitives';

/* --- Brand Logo --- */
export function BrandLogo({
  logoDataUrl,
  name,
  size = 'md',
}: {
  logoDataUrl?: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const sizeClass =
    size === 'sm'
      ? 'h-9 w-9 text-xs'
      : size === 'lg'
      ? 'h-14 w-14 text-base'
      : 'h-11 w-11 text-sm';

  const validLogo = logoDataUrl && isValidImageSrc(logoDataUrl) && !imgFailed;

  if (validLogo) {
    return (
      <div
        className={`${sizeClass} shrink-0 overflow-hidden rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-100 dark:bg-neutral-900 flex items-center justify-center`}
      >
        <img
          src={logoDataUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} shrink-0 rounded-full border border-neutral-300 dark:border-neutral-700 bg-black text-white dark:bg-white dark:text-black flex items-center justify-center font-semibold tracking-tight select-none`}
      aria-label={name}
    >
      {getInitials(name)}
    </div>
  );
}

/* --- Light / Dark Theme Toggle --- */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`spring-transition min-h-[40px] min-w-[40px] rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-black dark:text-white inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95 shrink-0 ${
        compact ? 'px-2.5' : 'px-3'
      }`}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={isDark ? 'sun' : 'moon'}
          initial={{ opacity: 0, rotate: -35, scale: 0.75 }}
          animate={{ opacity: 1, rotate: 0, scale: 1 }}
          exit={{ opacity: 0, rotate: 35, scale: 0.75 }}
          transition={{ duration: 0.18, ease: APPLE_EASE }}
          className="inline-flex items-center justify-center"
        >
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </motion.span>
      </AnimatePresence>
      {!compact && (
        <span className="hidden sm:inline text-xs font-medium">
          {isDark ? 'Light' : 'Dark'}
        </span>
      )}
    </button>
  );
}

/* --- Veg / Non-Veg Monochrome Indicator --- */
export function VegMark({ isVeg }: { isVeg: boolean }) {
  return (
    <span
      title={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-neutral-400 dark:border-neutral-600"
    >
      {isVeg ? (
        <span className="h-2 w-2 rounded-full bg-neutral-900 dark:bg-neutral-100" />
      ) : (
        <span className="h-0 w-0 border-x-[4px] border-x-transparent border-b-[7px] border-b-neutral-900 dark:border-b-neutral-100" />
      )}
    </span>
  );
}

/* --- Toast System --- */
interface ToastItem {
  id: number;
  message: string;
}

const ToastContext = createContext<{ showToast: (msg: string) => void }>({
  showToast: () => {},
});

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback((message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-4 z-[90] flex flex-col items-center gap-2 px-4 no-print"
      >
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout="position"
              initial={{ opacity: 0, y: -14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.96 }}
              transition={{ duration: 0.24, ease: APPLE_EASE }}
              className="pointer-events-auto max-w-[calc(100vw-2rem)] sm:max-w-sm rounded-full bg-black text-white dark:bg-white dark:text-black px-4 py-2.5 text-sm font-medium shadow-lg border border-neutral-800 dark:border-neutral-200 flex items-center gap-3"
            >
              <span className="truncate">{t.message}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                aria-label="Dismiss notification"
                className="opacity-70 hover:opacity-100 active:scale-90 transition-all shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/* --- Offline Banner + Auto-Recovery Toast --- */
export function OfflineBanner() {
  const isOnline = useOnlineStatus();
  const { showToast } = useToast();
  const wasOfflineRef = useRef(false);

  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      showToast('Back online');
    }
  }, [isOnline, showToast]);

  return (
    <AnimatePresence initial={false}>
      {!isOnline && (
        <motion.div
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          transition={{ duration: 0.24, ease: APPLE_EASE }}
          className="w-full bg-neutral-900 text-white dark:bg-neutral-100 dark:text-black px-4 py-2 text-xs font-medium flex items-center justify-center gap-2 border-b border-neutral-800 dark:border-neutral-200 no-print"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>Offline — please check your connection.</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* --- PWA Install Button --- */
export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;
  if (!isInstallable && !isIOS) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (isInstallable) {
            void install();
          } else {
            setShowIOSGuide(true);
          }
        }}
        className={`spring-transition inline-flex items-center justify-center gap-2 rounded-full border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-black dark:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 active:scale-[0.97] font-medium whitespace-nowrap shrink-0 min-h-[40px] ${
          compact ? 'px-3 py-1.5 text-xs' : 'px-4 py-2 text-xs'
        }`}
      >
        <Download className="h-3.5 w-3.5" />
        <span>Install app</span>
      </button>

      <AnimatePresence>
        {showIOSGuide && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.97 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full max-w-sm rounded-[24px] bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-lg font-semibold tracking-tight">Add to Home Screen</h3>
              <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                1. Tap the Share button in Safari.
                <br />
                2. Scroll down and tap Add to Home Screen.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full min-h-[44px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] spring-transition"
              >
                Done
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/* --- Skeleton Loader --- */
export function MenuSkeletonGrid() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div
          key={i}
          style={{ '--stagger-delay': `${i * 40}ms` } as React.CSSProperties}
          className="card-stagger-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 overflow-hidden bg-white dark:bg-neutral-950"
        >
          <div className="aspect-[4/3] w-full bg-neutral-100 dark:bg-neutral-900 skeleton-shimmer" />
          <div className="p-4 space-y-3">
            <div className="h-4 w-2/3 rounded bg-neutral-100 dark:bg-neutral-900 skeleton-shimmer" />
            <div className="h-3 w-full rounded bg-neutral-100 dark:bg-neutral-900 skeleton-shimmer" />
            <div className="flex items-center justify-between pt-1">
              <div className="h-4 w-16 rounded bg-neutral-100 dark:bg-neutral-900 skeleton-shimmer" />
              <div className="h-9 w-20 rounded-full bg-neutral-100 dark:bg-neutral-900 skeleton-shimmer" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/* --- Error Boundary --- */
interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'Something went wrong.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-white dark:bg-black text-black dark:text-white">
          <div className="max-w-md w-full rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-8 text-center">
            <div className="mx-auto h-12 w-12 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center mb-4">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
            <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
              Please try again or reload the page.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 inline-flex items-center justify-center gap-2 min-h-[44px] px-6 rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] spring-transition"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Reload page</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
