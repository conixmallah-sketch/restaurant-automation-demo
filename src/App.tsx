import React, { useEffect } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { isFirebaseConfigured, testConnection } from './firebase';
import { useAuth } from './context/AuthContext';
import { AuthProvider } from './context/AuthContext';
import { ClockProvider } from './context/ClockContext';
import { SettingsProvider } from './context/SettingsContext';
import { ThemeProvider } from './context/ThemeContext';
import { isStaffOrKitchenPath, RouterProvider, STAFF_BASE_PATH, useRouter } from './lib/router';
import { ErrorBoundary, ToastProvider } from './components/ui/Common';
import { APPLE_EASE } from './components/ui/MotionPrimitives';
import CustomerPage from './pages/CustomerPage';
import PrivacyPage from './pages/PrivacyPage';
import StaffLoginPage from './pages/StaffLoginPage';
import KitchenPage from './pages/KitchenPage';
import AdminPage from './pages/AdminPage';

function StaffSetupNotice() {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-white dark:bg-black text-black dark:text-white fade-enter">
      <div className="max-w-md w-full rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-8 space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">Firebase setup required</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
          TableOrder could not find a valid Firebase project configuration in{' '}
          <code className="font-mono text-xs">firebase-applet-config.json</code>.
        </p>
        <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
          Connect your Firebase project and reload the page. See <code className="font-mono">README.md</code> for first-run setup steps.
        </p>
      </div>
    </div>
  );
}

function CustomerUnavailableNotice() {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-white dark:bg-black text-black dark:text-white fade-enter">
      <div className="max-w-sm w-full rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-8 text-center space-y-2">
        <h1 className="text-lg font-semibold tracking-tight">Menu is temporarily unavailable</h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          Please try again in a moment or ask our server for assistance.
        </p>
      </div>
    </div>
  );
}

function NotFoundPage() {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-white dark:bg-black text-black dark:text-white fade-enter">
      <div className="max-w-sm w-full rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-8 text-center space-y-2">
        <h1 className="text-lg font-semibold tracking-tight">Page not found</h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          The page you requested could not be found.
        </p>
      </div>
    </div>
  );
}

function KitchenShortcutRedirect() {
  const { user, authReady, staffRole, staffLoading } = useAuth();
  const { navigate } = useRouter();

  useEffect(() => {
    if (!authReady || staffLoading) return;
    if (user && !user.isAnonymous && (staffRole === 'kitchen' || staffRole === 'owner')) {
      navigate(`${STAFF_BASE_PATH}/kitchen`, true);
    } else {
      navigate(`${STAFF_BASE_PATH}?to=kitchen`, true);
    }
  }, [user, authReady, staffRole, staffLoading, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-white dark:bg-black text-black dark:text-white fade-enter">
      <p className="text-sm text-neutral-500">Redirecting...</p>
    </div>
  );
}

function AppRoutes() {
  const { pathname } = useRouter();
  const normalized = pathname.replace(/\/+$/, '') || '/';

  // Inject <meta name="robots" content="noindex, nofollow"> on staff & kitchen routes
  useEffect(() => {
    const isStaff = isStaffOrKitchenPath(normalized);
    let robotsMeta = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    if (isStaff) {
      if (!robotsMeta) {
        robotsMeta = document.createElement('meta');
        robotsMeta.name = 'robots';
        document.head.appendChild(robotsMeta);
      }
      robotsMeta.content = 'noindex, nofollow';
    } else if (robotsMeta) {
      robotsMeta.remove();
    }
  }, [normalized]);

  let content: React.ReactNode = <NotFoundPage />;
  if (normalized === '/') {
    content = <CustomerPage />;
  } else if (normalized === '/privacy') {
    content = <PrivacyPage />;
  } else if (normalized === STAFF_BASE_PATH) {
    content = <StaffLoginPage />;
  } else if (normalized === `${STAFF_BASE_PATH}/kitchen`) {
    content = <KitchenPage />;
  } else if (normalized === '/kitchen') {
    content = <KitchenShortcutRedirect />;
  } else if (normalized === `${STAFF_BASE_PATH}/admin`) {
    content = <AdminPage />;
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={normalized}
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.2, ease: APPLE_EASE }}
      >
        {content}
      </motion.div>
    </AnimatePresence>
  );
}

export default function App() {
  useEffect(() => {
    if (isFirebaseConfigured) {
      void testConnection();
    }
  }, []);

  if (!isFirebaseConfigured) {
    const currentPath =
      typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/';
    if (currentPath === '/privacy') {
      return (
        <ThemeProvider>
          <RouterProvider>
            <PrivacyPage />
          </RouterProvider>
        </ThemeProvider>
      );
    }
    if (isStaffOrKitchenPath(currentPath)) {
      return <StaffSetupNotice />;
    }
    return <CustomerUnavailableNotice />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <ThemeProvider>
          <RouterProvider>
            <AuthProvider>
              <SettingsProvider>
                <ClockProvider>
                  <ToastProvider>
                    <AppRoutes />
                  </ToastProvider>
                </ClockProvider>
              </SettingsProvider>
            </AuthProvider>
          </RouterProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </MotionConfig>
  );
}
