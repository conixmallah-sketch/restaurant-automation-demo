import React, { useEffect, useState } from 'react';
import { Check, Copy, LogOut, RefreshCw } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useAuth } from '../../context/AuthContext';
import { useSettings } from '../../context/SettingsContext';
import { STAFF_BASE_PATH, useRouter } from '../../lib/router';
import type { StaffRole } from '../../types';
import { BrandLogo, OfflineBanner } from '../ui/Common';
import { APPLE_EASE } from '../ui/MotionPrimitives';

const LOGIN_THROTTLE_KEY = 'tableorder_staff_login_throttle_v1';
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 30000;

interface ThrottleState {
  failures: number;
  lockedUntil: number;
}

function readThrottleState(): ThrottleState {
  try {
    const raw = window.sessionStorage.getItem(LOGIN_THROTTLE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThrottleState>;
      return {
        failures: typeof parsed.failures === 'number' ? parsed.failures : 0,
        lockedUntil: typeof parsed.lockedUntil === 'number' ? parsed.lockedUntil : 0,
      };
    }
  } catch {
    // Ignore storage issues
  }
  return { failures: 0, lockedUntil: 0 };
}

function writeThrottleState(state: ThrottleState): void {
  try {
    window.sessionStorage.setItem(LOGIN_THROTTLE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage issues
  }
}

export function StaffLoginForm() {
  const { signInStaff } = useAuth();
  const { settings } = useSettings();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number>(() => readThrottleState().lockedUntil);
  const [secondsLeft, setSecondsLeft] = useState<number>(() =>
    Math.max(0, Math.ceil((readThrottleState().lockedUntil - Date.now()) / 1000))
  );

  useEffect(() => {
    if (lockedUntil <= Date.now()) {
      setSecondsLeft(0);
      return;
    }
    setSecondsLeft(Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)));
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    if (lockedUntil > Date.now()) {
      const waitSec = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000));
      setError(`Too many failed attempts. Please wait ${waitSec}s before trying again.`);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await signInStaff(email, password);
      writeThrottleState({ failures: 0, lockedUntil: 0 });
      setLockedUntil(0);
    } catch {
      const prev = readThrottleState();
      const nextFailures = prev.failures + 1;
      if (nextFailures >= MAX_FAILED_ATTEMPTS) {
        const nextLock = Date.now() + LOCKOUT_DURATION_MS;
        writeThrottleState({ failures: 0, lockedUntil: nextLock });
        setLockedUntil(nextLock);
        setError('Too many failed attempts. Please wait 30s before trying again.');
      } else {
        writeThrottleState({ failures: nextFailures, lockedUntil: 0 });
        setError('Incorrect email or password');
      }
    } finally {
      setLoading(false);
    }
  };

  const isLocked = secondsLeft > 0;

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-black text-black dark:text-white">
      <OfflineBanner />
      <main className="flex-1 flex items-center justify-center p-6">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: APPLE_EASE }}
          className="w-full max-w-sm space-y-8"
        >
          <div className="text-center space-y-3">
            <div className="flex justify-center">
              <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="lg" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{settings.name}</h1>
            </div>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Email
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@restaurant.com"
                className="w-full min-h-[46px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-4 text-base focus:outline-none focus:border-black dark:focus:border-white spring-transition"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[46px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-4 text-base focus:outline-none focus:border-black dark:focus:border-white spring-transition"
              />
            </div>

            <AnimatePresence initial={false}>
              {error && (
                <motion.p
                  key="login-error"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: APPLE_EASE }}
                  className="text-xs text-neutral-700 dark:text-neutral-300 rounded-[12px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 p-3"
                >
                  {isLocked ? `Too many failed attempts. Please wait ${secondsLeft}s before trying again.` : error}
                </motion.p>
              )}
            </AnimatePresence>

            <button
              type="submit"
              disabled={loading || isLocked}
              className="spring-transition w-full min-h-[48px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] disabled:opacity-50"
            >
              {loading ? 'Signing in...' : isLocked ? `Wait ${secondsLeft}s` : 'Sign in'}
            </button>
          </form>
        </motion.div>
      </main>
    </div>
  );
}

export function NoAccessScreen() {
  const { user, staffErrorCode, signOutUser, refreshStaffRole, staffLoading } = useAuth();
  const { settings } = useSettings();
  const [copied, setCopied] = useState(false);

  const uid = user?.uid || '';

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-black text-black dark:text-white">
      <OfflineBanner />
      <main className="flex-1 flex items-center justify-center p-6">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: APPLE_EASE }}
          className="w-full max-w-md rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-7 space-y-6"
        >
          <div className="flex items-center gap-3">
            <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="md" />
            <div>
              <h1 className="text-xl font-semibold tracking-tight">No access yet</h1>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Your account is signed in without a staff role.
              </p>
            </div>
          </div>

          <div className="space-y-3 rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 p-4">
            <div>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">Signed-in email</p>
              <p className="text-sm font-medium mt-0.5 break-all">
                {user?.email || 'No email on account'}
              </p>
            </div>

            <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">User UID</p>
                <p className="text-xs font-mono mt-0.5 break-all">{uid}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const clip = navigator.clipboard;
                  if (!clip?.writeText) return;
                  void clip
                    .writeText(uid)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    })
                    .catch(() => {});
                }}
                className="spring-transition active:scale-[0.97] min-h-[40px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-black text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
              >
                <AnimatePresence mode="wait" initial={false}>
                  {copied ? (
                    <motion.span
                      key="copied"
                      initial={{ scale: 0.7, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.7, opacity: 0 }}
                      transition={{ duration: 0.14 }}
                      className="inline-flex"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </motion.span>
                  ) : (
                    <motion.span
                      key="copy"
                      initial={{ scale: 0.7, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.7, opacity: 0 }}
                      transition={{ duration: 0.14 }}
                      className="inline-flex"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </motion.span>
                  )}
                </AnimatePresence>
                <span>{copied ? 'Copied' : 'Copy UID'}</span>
              </button>
            </div>

            {staffErrorCode && (
              <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800">
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Firestore read error code
                </p>
                <p className="text-xs font-mono mt-0.5">{staffErrorCode}</p>
              </div>
            )}
          </div>

          <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
            Ask the owner to create Firestore document{' '}
            <span className="font-mono text-xs text-black dark:text-white">
              staff/{uid || '<this UID>'}
            </span>{' '}
            with field <span className="font-mono text-xs text-black dark:text-white">role = owner</span> or{' '}
            <span className="font-mono text-xs text-black dark:text-white">kitchen</span>.
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <button
              type="button"
              disabled={staffLoading}
              onClick={() => void refreshStaffRole()}
              className="spring-transition active:scale-[0.98] flex-1 min-h-[46px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-sm font-medium inline-flex items-center justify-center gap-2 hover:bg-neutral-50 dark:hover:bg-neutral-900"
            >
              <RefreshCw className={`h-4 w-4 ${staffLoading ? 'animate-spin' : ''}`} />
              <span>Recheck access</span>
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="spring-transition active:scale-[0.98] flex-1 min-h-[46px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium inline-flex items-center justify-center gap-2"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign out</span>
            </button>
          </div>
        </motion.div>
      </main>
    </div>
  );
}

export function StaffAccessGate({
  allowedRoles,
  children,
}: {
  allowedRoles: StaffRole[];
  children: React.ReactNode;
}) {
  const { user, authReady, staffRole, staffLoading } = useAuth();
  const { navigate } = useRouter();

  const shouldRedirectKitchen =
    authReady &&
    !staffLoading &&
    user &&
    !user.isAnonymous &&
    staffRole === 'kitchen' &&
    !allowedRoles.includes('kitchen');

  useEffect(() => {
    if (shouldRedirectKitchen) {
      navigate(`${STAFF_BASE_PATH}/kitchen`, true);
    }
  }, [shouldRedirectKitchen, navigate]);

  if (!authReady || staffLoading || shouldRedirectKitchen) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white dark:bg-black text-black dark:text-white fade-enter">
        <div className="text-sm text-neutral-500">Checking access...</div>
      </div>
    );
  }

  // Unauthenticated or anonymous guest -> show minimal staff email/password login
  if (!user || user.isAnonymous) {
    return <StaffLoginForm />;
  }

  // Signed in without a valid or permitted staff role -> No access yet screen
  if (!staffRole || !allowedRoles.includes(staffRole)) {
    return <NoAccessScreen />;
  }

  return <>{children}</>;
}
