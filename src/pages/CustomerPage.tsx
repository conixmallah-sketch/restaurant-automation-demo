import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import {
  Bell,
  Check,
  Clock,
  Copy,
  HelpCircle,
  MapPin,
  Menu,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  UtensilsCrossed,
  Wifi,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useSyncedClock } from '../context/ClockContext';
import { useSettings } from '../context/SettingsContext';
import { partitionCustomerOrders } from '../lib/customerOrders';
import { isCustomerTablePaymentDue } from '../lib/paymentDue';
import {
  buildTableSessionPath,
  clampNumberOfTables,
  extractTableCodeParam,
  isValidTableNumberStr,
} from '../lib/qrParams';
import { useRouter } from '../lib/router';
import {
  selectPostPaymentOrders,
  validateRatingSubmission,
} from '../lib/reviews';
import {
  createServerTableSession,
  evaluateTableSessionValidity,
  EXPIRED_TABLE_SESSION_MESSAGE,
  isPermissionDeniedError,
  verifyActiveTableSessionFromServer,
} from '../lib/tableSessions';
import {
  computeOrderTotal,
  generateCouponCode,
  isValidGoogleMapsUrl,
  isValidGoogleReviewUrl,
  playNotificationSound,
  recordOrderDoneTime,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
  sanitizeText,
  toDate,
} from '../lib/utils';
import type { CartEntry, MenuItem, Order, PayMethod, Review } from '../types';
import {
  BrandLogo,
  MenuSkeletonGrid,
  OfflineBanner,
  ThemeToggle,
  useToast,
} from '../components/ui/Common';
import {
  AnimatedCheckmark,
  APPLE_EASE,
  APPLE_SHEET_SPRING,
  APPLE_SPRING,
} from '../components/ui/MotionPrimitives';
import { ItemDetailSheet, MenuCard } from '../components/customer/MenuCard';
import { CartModal, FloatingCartBar } from '../components/customer/CartSheet';
import { OrderTracker } from '../components/customer/OrderTracker';
import { CustomerOrderHistory } from '../components/customer/CustomerOrderHistory';
import { MealRatingCard } from '../components/customer/MealRatingCard';
import {
  CustomerOnboardingTour,
  WelcomeTourTooltip,
} from '../components/customer/CustomerOnboardingTour';
import {
  buildCustomerTourSteps,
  hasCompletedCustomerTour,
  markCustomerTourCompleted,
  type CustomerTourStepId,
} from '../lib/customerTour';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

function getCartStorageKey(tableId: string, uid?: string | null): string {
  return `tableorder_cart_v1_${tableId}_${uid || 'pending'}`;
}

function getLastOrderStorageKey(tableId: string, uid?: string | null): string {
  return `tableorder_last_order_${tableId}_${uid || 'pending'}`;
}

function getLastCallStorageKey(tableId: string, uid?: string | null): string {
  return `tableorder_last_call_${tableId}_${uid || 'pending'}`;
}

interface ResolvedCodeDoc {
  code: string;
  exists: boolean;
  tableId: string;
  tableNumber: number;
}

type TableLookupState =
  | { status: 'idle' }
  | { status: 'resolving'; code: string }
  | { status: 'resolved'; tableId: string; code: string }
  | {
      status: 'invalid';
      reason: 'invalid_format' | 'not_found' | 'unconfigured' | 'unavailable';
      message: string;
    };

type TableSessionState =
  | { status: 'idle' }
  | { status: 'initializing' }
  | {
      status: 'active';
      sessionId: string;
      tableId: string;
      tableCode: string;
      epoch: number;
      createdAtMs: number | null;
      lastPaidAtMs: number | null;
      expiresAtMs: number | null;
    }
  | { status: 'expired'; message: string }
  | { status: 'error'; message: string };

export default function CustomerPage() {
  const { search, navigate } = useRouter();
  const { user, authReady, anonLoading, anonError, ensureAnonymousCustomer } = useAuth();
  const { nowMs, applyServerTimestampSample, resyncServerClock } = useSyncedClock();
  const { settings, settingsLoading } = useSettings();
  const { showToast } = useToast();
  const isOnline = useOnlineStatus();

  const { rawTableParam, validTableCode, rawSessionParam, validSessionId } = useMemo(
    () => extractTableCodeParam(search),
    [search]
  );

  const [resolvedCodeDoc, setResolvedCodeDoc] = useState<ResolvedCodeDoc | null>(null);
  const [codeLookupError, setCodeLookupError] = useState(false);
  const [lookupRetryNonce, setLookupRetryNonce] = useState(0);
  const [tableSession, setTableSession] = useState<TableSessionState>({ status: 'idle' });
  const [sessionRetryNonce, setSessionRetryNonce] = useState(0);

  const tableLookup = useMemo<TableLookupState>(() => {
    if (!rawTableParam) {
      return { status: 'idle' };
    }
    if (!validTableCode) {
      return {
        status: 'invalid',
        reason: 'invalid_format',
        message: 'This table QR link is invalid. Please scan the QR code on your table.',
      };
    }
    if (!isFirebaseConfigured || !db) {
      return {
        status: 'invalid',
        reason: 'unavailable',
        message: 'Ordering service is unavailable right now.',
      };
    }
    if (codeLookupError) {
      return {
        status: 'invalid',
        reason: 'unavailable',
        message:
          'Could not verify this table code right now. Please check your connection and try again.',
      };
    }
    if (!resolvedCodeDoc || resolvedCodeDoc.code !== validTableCode || settingsLoading) {
      return { status: 'resolving', code: validTableCode };
    }
    if (!resolvedCodeDoc.exists) {
      return {
        status: 'invalid',
        reason: 'not_found',
        message:
          'This table QR code is invalid or has been updated. Please scan the current QR code on your table.',
      };
    }
    const maxTables = clampNumberOfTables(settings.numberOfTables);
    const num = resolvedCodeDoc.tableNumber;
    const tid = String(num);
    if (
      !Number.isInteger(num) ||
      num < 1 ||
      num > maxTables ||
      !isValidTableNumberStr(tid) ||
      (resolvedCodeDoc.tableId && resolvedCodeDoc.tableId !== tid)
    ) {
      return {
        status: 'invalid',
        reason: 'unconfigured',
        message: 'This table is not currently active. Please ask our server or scan another table QR code.',
      };
    }
    return {
      status: 'resolved',
      tableId: tid,
      code: validTableCode,
    };
  }, [
    rawTableParam,
    validTableCode,
    codeLookupError,
    resolvedCodeDoc,
    settingsLoading,
    settings.numberOfTables,
  ]);

  const isTableResolved = tableLookup.status === 'resolved';
  const resolvedTableId = isTableResolved ? tableLookup.tableId : '';

  // Menu & Reviews state
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(true);
  const [menuFailed, setMenuFailed] = useState(false);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [kitchenStatuses, setKitchenStatuses] = useState<Record<string, Order['status']>>({});
  const [reviewsByOrder, setReviewsByOrder] = useState<Record<string, Review>>({});
  const [rewardCouponsByOrder, setRewardCouponsByOrder] = useState<Record<string, string>>({});
  const [reviewsLoaded, setReviewsLoaded] = useState(false);
  const [promotedPaidOrderIds, setPromotedPaidOrderIds] = useState<string[]>([]);
  const [expiredHistoryOpen, setExpiredHistoryOpen] = useState(false);

  // Search & Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [dietFilter, setDietFilter] = useState<'all' | 'veg' | 'nonveg'>('all');
  const [bestsellerOnly, setBestsellerOnly] = useState(false);

  // Cart & Modals
  const [cart, setCart] = useState<CartEntry[]>([]);
  const [orderNote, setOrderNote] = useState('');
  const [couponInput, setCouponInput] = useState('');
  const [cartOpen, setCartOpen] = useState(false);
  const [detailItem, setDetailItem] = useState<MenuItem | null>(null);
  const [wifiOpen, setWifiOpen] = useState(false);
  const [copiedWifi, setCopiedWifi] = useState(false);

  // Ordering, Session & Cooldowns
  const [placingOrder, setPlacingOrder] = useState(false);
  const [failedOrderBanner, setFailedOrderBanner] = useState(false);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [hasPendingWaiterCall, setHasPendingWaiterCall] = useState(false);
  const [cooldownNonce, setCooldownNonce] = useState(0);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [doNotRefreshOpen, setDoNotRefreshOpen] = useState(false);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [ordersError, setOrdersError] = useState(false);
  const [ordersRetryNonce, setOrdersRetryNonce] = useState(0);
  const [sessionLost, setSessionLost] = useState(false);
  const [customerView, setCustomerView] = useState<'main' | 'history'>('main');
  const [navMenuOpen, setNavMenuOpen] = useState(false);
  const [tourStage, setTourStage] = useState<'idle' | 'welcome' | 'active'>('idle');
  const [tourStepId, setTourStepId] = useState<CustomerTourStepId>('menu');

  const navMenuRef = useRef<HTMLDivElement | null>(null);
  const prevStatusesRef = useRef<Map<string, Order['status']>>(new Map());
  const initialOrdersLoadedRef = useRef(false);
  const pendingOrderIdsRef = useRef<Set<string>>(new Set());
  const checkedReviewIdsRef = useRef<Set<string>>(new Set());
  const checkedRewardIdsRef = useRef<Set<string>>(new Set());
  const knownSessionIdsRef = useRef<Set<string>>(new Set());
  const placingOrderLockRef = useRef(false);
  const callWaiterLockRef = useRef(false);
  const requestBillLockRef = useRef(false);
  const prevSessionUidRef = useRef<string | null>(null);
  const hasCheckedWelcomeTourRef = useRef(false);
  const tourAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tourStateRef = useRef<{ stage: 'idle' | 'welcome' | 'active'; stepId: CustomerTourStepId }>({
    stage: 'idle',
    stepId: 'menu',
  });
  tourStateRef.current = { stage: tourStage, stepId: tourStepId };
  const sessionCreationRef = useRef<{
    key: string;
    promise: Promise<{ sessionId: string; epoch: number }>;
  } | null>(null);
  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim().toLowerCase()), 240);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Reset view when QR table code changes
  useEffect(() => {
    setCustomerView('main');
    setExpiredHistoryOpen(false);
    setNavMenuOpen(false);
  }, [validTableCode]);

  // Reset cached review lookups if Firebase user changes
  useEffect(() => {
    checkedReviewIdsRef.current = new Set();
    checkedRewardIdsRef.current = new Set();
    setReviewsByOrder({});
    setRewardCouponsByOrder({});
    setReviewsLoaded(false);
    setPromotedPaidOrderIds([]);
  }, [user?.uid]);

  // Clean up pending tour timers
  useEffect(() => {
    return () => {
      if (tourAdvanceTimerRef.current) {
        clearTimeout(tourAdvanceTimerRef.current);
        tourAdvanceTimerRef.current = null;
      }
    };
  }, []);

  // Close hamburger menu on outside pointer or Escape key (paused during active tour so floating tooltip clicks keep menu open)
  useEffect(() => {
    if (!navMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (tourStateRef.current.stage === 'active') return;
      if (navMenuRef.current && !navMenuRef.current.contains(e.target as Node)) {
        setNavMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNavMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [navMenuOpen]);

  // Cooldown timers scoped by resolvedTableId + UID (independent per customer)
  const { orderCooldownSec, waiterCooldownSec } = useMemo(() => {
    if (!resolvedTableId) {
      return { orderCooldownSec: 0, waiterCooldownSec: 0 };
    }
    // Reference nowMs & cooldownNonce to recompute each second and immediately after actions
    void nowMs;
    void cooldownNonce;
    const now = Date.now();
    const lastOrder = Number(
      safeStorageGet(getLastOrderStorageKey(resolvedTableId, user?.uid)) || '0'
    );
    const lastCall = Number(
      safeStorageGet(getLastCallStorageKey(resolvedTableId, user?.uid)) || '0'
    );
    return {
      orderCooldownSec: Math.max(0, Math.ceil((lastOrder + 60000 - now) / 1000)),
      waiterCooldownSec: Math.max(0, Math.ceil((lastCall + 120000 - now) / 1000)),
    };
  }, [resolvedTableId, user?.uid, nowMs, cooldownNonce]);

  // Load persisted cart per resolvedTableId + UID (isolates different customer sessions cleanly)
  useEffect(() => {
    if (!resolvedTableId) {
      setCart([]);
      return;
    }
    const uid = user?.uid || null;
    if (prevSessionUidRef.current && uid && prevSessionUidRef.current !== uid) {
      setOrderNote('');
      setCouponInput('');
      setKitchenStatuses({});
      checkedReviewIdsRef.current = new Set();
      checkedRewardIdsRef.current = new Set();
      setReviewsByOrder({});
      setRewardCouponsByOrder({});
      prevStatusesRef.current = new Map();
      initialOrdersLoadedRef.current = false;
      pendingOrderIdsRef.current.clear();
    }
    if (uid) {
      prevSessionUidRef.current = uid;
    }

    try {
      const scopedKey = getCartStorageKey(resolvedTableId, uid);
      const savedScoped = safeStorageGet(scopedKey);
      if (savedScoped) {
        const parsed = JSON.parse(savedScoped) as CartEntry[];
        if (Array.isArray(parsed)) {
          setCart(parsed);
          return;
        }
      }

      if (uid) {
        const pendingKey = getCartStorageKey(resolvedTableId, null);
        const pendingRaw = safeStorageGet(pendingKey);
        if (pendingRaw) {
          const parsedPending = JSON.parse(pendingRaw) as CartEntry[];
          if (Array.isArray(parsedPending) && parsedPending.length > 0) {
            safeStorageSet(scopedKey, JSON.stringify(parsedPending));
            safeStorageRemove(pendingKey);
            setCart(parsedPending);
            return;
          }
          safeStorageRemove(pendingKey);
        }
      }
    } catch {
      // Ignore malformed storage
    }
    setCart([]);
  }, [resolvedTableId, user?.uid]);

  // Persist cart per resolvedTableId + UID
  useEffect(() => {
    if (!resolvedTableId) return;
    safeStorageSet(getCartStorageKey(resolvedTableId, user?.uid), JSON.stringify(cart));
  }, [cart, resolvedTableId, user?.uid]);

  // Resolve 7-char random table code from Firestore tableCodes/{code}
  useEffect(() => {
    setCodeLookupError(false);
    if (!isFirebaseConfigured || !db || !validTableCode) {
      setResolvedCodeDoc(null);
      return;
    }

    let cancelled = false;
    let resolvedFromServer = false;
    const codeRef = doc(db, 'tableCodes', validTableCode);

    const serverFallbackTimer = setTimeout(() => {
      if (cancelled || resolvedFromServer) return;
      void getDocFromServer(codeRef)
        .then((serverSnap) => {
          if (cancelled || resolvedFromServer) return;
          resolvedFromServer = true;
          if (!serverSnap.exists()) {
            setCodeLookupError(false);
            setResolvedCodeDoc({
              code: validTableCode,
              exists: false,
              tableId: '',
              tableNumber: 0,
            });
            return;
          }
          const data = serverSnap.data();
          const tableNumber = Number(data.tableNumber || data.tableId || 0);
          const tableId = String(data.tableId || tableNumber || '');
          setCodeLookupError(false);
          setResolvedCodeDoc({
            code: validTableCode,
            exists: true,
            tableId,
            tableNumber,
          });
        })
        .catch(() => {
          if (!cancelled && !resolvedFromServer) {
            setCodeLookupError(true);
          }
        });
    }, 6000);

    const unsub = onSnapshot(
      codeRef,
      { includeMetadataChanges: true },
      (snap) => {
        if (!snap.exists()) {
          if (snap.metadata.fromCache) {
            if (!isOnlineRef.current) {
              setCodeLookupError(true);
            }
            return;
          }
          resolvedFromServer = true;
          setCodeLookupError(false);
          setResolvedCodeDoc({
            code: validTableCode,
            exists: false,
            tableId: '',
            tableNumber: 0,
          });
          return;
        }
        resolvedFromServer = true;
        const data = snap.data();
        const tableNumber = Number(data.tableNumber || data.tableId || 0);
        const tableId = String(data.tableId || tableNumber || '');
        setCodeLookupError(false);
        setResolvedCodeDoc({
          code: validTableCode,
          exists: true,
          tableId,
          tableNumber,
        });
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, `tableCodes/${validTableCode}`);
        } catch {
          // Structured error logged in dev; surface connection error state
        }
        setCodeLookupError(true);
      }
    );

    return () => {
      cancelled = true;
      clearTimeout(serverFallbackTimer);
      unsub();
    };
  }, [validTableCode, lookupRetryNonce]);

  // Silent anonymous auth once a valid table code resolves to an active table
  useEffect(() => {
    if (
      isTableResolved &&
      authReady &&
      !user &&
      !anonLoading &&
      isFirebaseConfigured &&
      isOnline
    ) {
      void ensureAnonymousCustomer();
    }
  }, [isTableResolved, authReady, user, anonLoading, isOnline, ensureAnonymousCustomer]);

  // Server-validated table session lifecycle:
  // - If URL includes ?session=..., validate against Firestore tableSessions + tableStates (never auto-recreate expired history URLs)
  // - If URL has only ?table=<code>, create a unique server-tracked session and replace URL with ?table=<code>&session=<sessionId>
  useEffect(() => {
    if (!isTableResolved || !resolvedTableId || !validTableCode) {
      setTableSession({ status: 'idle' });
      return;
    }

    if (rawSessionParam && !validSessionId) {
      setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
      return;
    }

    if (!isFirebaseConfigured || !db) {
      setTableSession({
        status: 'error',
        message: 'Ordering service is unavailable right now.',
      });
      return;
    }

    if (!authReady || anonLoading) {
      setTableSession((prev) =>
        prev.status === 'active' &&
        prev.sessionId === validSessionId &&
        prev.tableId === resolvedTableId &&
        prev.tableCode === validTableCode
          ? prev
          : { status: 'initializing' }
      );
      return;
    }

    if (!user?.uid) {
      if (anonError || !isOnline) {
        setTableSession({
          status: 'error',
          message:
            'Could not start a secure table session. Please check your connection and try again.',
        });
      } else {
        setTableSession({ status: 'initializing' });
      }
      return;
    }

    let cancelled = false;
    const uid = user.uid;

    // Fresh QR scan without ?session= parameter -> create unique server-tracked session
    if (!rawSessionParam) {
      if (!isOnline) {
        setTableSession({
          status: 'error',
          message:
            'Could not start a table session while offline. Please check your connection and try again.',
        });
        return;
      }

      setTableSession({ status: 'initializing' });
      const creationKey = `${resolvedTableId}:${validTableCode}:${uid}:${sessionRetryNonce}`;
      let pending = sessionCreationRef.current;
      if (!pending || pending.key !== creationKey) {
        const promise = createServerTableSession({
          tableId: resolvedTableId,
          tableCode: validTableCode,
          uid,
        });
        pending = { key: creationKey, promise };
        sessionCreationRef.current = pending;
      }

      void pending.promise
        .then(({ sessionId, epoch }) => {
          if (cancelled) return;
          if (sessionCreationRef.current?.key === creationKey) {
            sessionCreationRef.current = null;
          }
          setTableSession({
            status: 'active',
            sessionId,
            tableId: resolvedTableId,
            tableCode: validTableCode,
            epoch,
            createdAtMs: null,
            lastPaidAtMs: null,
            expiresAtMs: null,
          });
          navigate(buildTableSessionPath(validTableCode, sessionId), true);
        })
        .catch(() => {
          if (cancelled) return;
          if (sessionCreationRef.current?.key === creationKey) {
            sessionCreationRef.current = null;
          }
          setTableSession({
            status: 'error',
            message:
              'Could not verify your table session right now. Please check your connection and try again.',
          });
        });

      return () => {
        cancelled = true;
      };
    }

    // URL has ?session=<validSessionId> -> validate against server and monitor real-time changes
    const targetSessionId = validSessionId;
    setTableSession((prev) =>
      prev.status === 'active' &&
      prev.sessionId === targetSessionId &&
      prev.tableId === resolvedTableId &&
      prev.tableCode === validTableCode
        ? prev
        : { status: 'initializing' }
    );

    const sessionRef = doc(db, 'tableSessions', targetSessionId);
    const stateRef = doc(db, 'tableStates', resolvedTableId);

    let hasSessionSnap = false;
    let sessionExists = false;
    let latestSessionData: {
      sessionId?: unknown;
      tableId?: unknown;
      tableCode?: unknown;
      uid?: unknown;
      epoch?: unknown;
      status?: unknown;
      createdAtMs?: number | null;
      lastPaidAtMs?: number | null;
    } | null = null;

    let hasStateSnap = false;
    let latestEpoch = 1;

    const evaluateCurrent = () => {
      if (cancelled || !hasSessionSnap || !hasStateSnap) return;
      const result = evaluateTableSessionValidity({
        sessionExists,
        session: latestSessionData,
        expectedSessionId: targetSessionId,
        expectedTableId: resolvedTableId,
        expectedTableCode: validTableCode,
        expectedUid: uid,
        currentEpoch: latestEpoch,
        nowMs: nowMsRef.current,
      });

      if (result.valid) {
        setTableSession({
          status: 'active',
          sessionId: result.sessionId,
          tableId: result.tableId,
          tableCode: validTableCode,
          epoch: result.epoch,
          createdAtMs: result.createdAtMs,
          lastPaidAtMs: result.lastPaidAtMs,
          expiresAtMs: result.expiresAtMs,
        });
      } else {
        setCartOpen(false);
        setTourStage('idle');
        setTableSession({
          status: 'expired',
          message: EXPIRED_TABLE_SESSION_MESSAGE,
        });
      }
    };

    void verifyActiveTableSessionFromServer({
      sessionId: targetSessionId,
      tableId: resolvedTableId,
      tableCode: validTableCode,
      uid,
      nowMs: nowMsRef.current,
    })
      .then((res) => {
        if (cancelled) return;
        if (!res.valid) {
          setCartOpen(false);
          setTourStage('idle');
          setTableSession({
            status: 'expired',
            message: EXPIRED_TABLE_SESSION_MESSAGE,
          });
        } else {
          setTableSession({
            status: 'active',
            sessionId: res.sessionId,
            tableId: res.tableId,
            tableCode: validTableCode,
            epoch: res.epoch,
            createdAtMs: res.createdAtMs,
            lastPaidAtMs: res.lastPaidAtMs,
            expiresAtMs: res.expiresAtMs,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTableSession((prev) =>
            prev.status === 'active'
              ? prev
              : {
                  status: 'error',
                  message:
                    'Could not verify your table session. Please check your connection and try again.',
                }
          );
        }
      });

    const unsubSession = onSnapshot(
      sessionRef,
      (snap) => {
        hasSessionSnap = true;
        sessionExists = snap.exists();
        if (snap.exists()) {
          const d = snap.data();
          latestSessionData = {
            sessionId: d.sessionId,
            tableId: d.tableId,
            tableCode: d.tableCode,
            uid: d.uid,
            epoch: d.epoch,
            status: d.status,
            createdAtMs: toDate(d.createdAt as Timestamp | null)?.getTime() ?? null,
            lastPaidAtMs: toDate(d.lastPaidAt as Timestamp | null)?.getTime() ?? null,
          };
        } else {
          latestSessionData = null;
        }
        evaluateCurrent();
      },
      (err) => {
        if (cancelled) return;
        if (isPermissionDeniedError(err)) {
          setCartOpen(false);
          setTableSession({
            status: 'expired',
            message: EXPIRED_TABLE_SESSION_MESSAGE,
          });
          return;
        }
        setTableSession((prev) =>
          prev.status === 'active'
            ? prev
            : {
                status: 'error',
                message:
                  'Could not verify your table session. Please check your connection and try again.',
              }
        );
      }
    );

    const unsubState = onSnapshot(
      stateRef,
      (snap) => {
        hasStateSnap = true;
        if (snap.exists()) {
          const ep = Number(snap.data()?.epoch || 1);
          latestEpoch = Number.isInteger(ep) && ep >= 1 ? ep : 1;
        } else {
          latestEpoch = 1;
        }
        evaluateCurrent();
      },
      () => {
        // Non-blocking if initial server check succeeded
      }
    );

    return () => {
      cancelled = true;
      unsubSession();
      unsubState();
    };
  }, [
    isTableResolved,
    resolvedTableId,
    validTableCode,
    rawSessionParam,
    validSessionId,
    authReady,
    anonLoading,
    anonError,
    user?.uid,
    isOnline,
    sessionRetryNonce,
    navigate,
  ]);

  const isSessionActive = tableSession.status === 'active';
  const activeSessionId = isSessionActive ? tableSession.sessionId : '';
  const activeSessionExpiresAtMs = isSessionActive ? tableSession.expiresAtMs : null;

  // Automatically expire active table session when synced server clock passes the 10-minute post-payment countdown or 6h TTL
  useEffect(() => {
    if (!isSessionActive || activeSessionExpiresAtMs === null) {
      return;
    }
    const expireIfPastDeadline = () => {
      if (nowMsRef.current >= activeSessionExpiresAtMs) {
        setCartOpen(false);
        setTourStage('idle');
        setTableSession({
          status: 'expired',
          message: EXPIRED_TABLE_SESSION_MESSAGE,
        });
      }
    };
    if (nowMs >= activeSessionExpiresAtMs) {
      expireIfPastDeadline();
      return;
    }
    const remainingMs = Math.max(0, activeSessionExpiresAtMs - nowMs);
    const timer = setTimeout(expireIfPastDeadline, Math.min(remainingMs + 50, 2147483647));
    return () => clearTimeout(timer);
  }, [isSessionActive, activeSessionExpiresAtMs, nowMs]);

  // Track session IDs observed during this visit so newly paid orders stay available to rate even after payment expires the session
  useEffect(() => {
    if (activeSessionId) knownSessionIdsRef.current.add(activeSessionId);
    if (validSessionId) knownSessionIdsRef.current.add(validSessionId);
  }, [activeSessionId, validSessionId]);

  // Subscribe to menu once table code resolves
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !isTableResolved) {
      setMenuLoading(true);
      return;
    }

    const unsub = onSnapshot(
      collection(db, 'menu'),
      (snap) => {
        const items: MenuItem[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name || ''),
            category: String(data.category || 'Mains'),
            price: Number(data.price || 0),
            description: String(data.description || ''),
            isVeg: Boolean(data.isVeg),
            spice: (data.spice as MenuItem['spice']) || 'none',
            bestseller: Boolean(data.bestseller),
            prepTime: Number(data.prepTime || 15),
            imageUrl: String(data.imageUrl || ''),
            imageData: typeof data.imageData === 'string' ? data.imageData : '',
            available: Boolean(data.available),
          };
        });
        items.sort((a, b) => {
          if (a.category !== b.category) return a.category.localeCompare(b.category);
          if (a.bestseller !== b.bestseller) return a.bestseller ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setMenuItems(items);
        setMenuFailed(false);
        setMenuLoading(false);
      },
      (err) => {
        setMenuLoading(false);
        setMenuFailed(true);
        try {
          handleFirestoreError(err, OperationType.LIST, 'menu');
        } catch {
          // Handled cleanly
        }
      }
    );

    return () => unsub();
  }, [isTableResolved]);

  // Subscribe to non-hidden reviews once table code resolves
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !isTableResolved) return;

    const q = query(collection(db, 'reviews'), where('hidden', '==', false));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: Review[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            orderId: String(data.orderId || d.id),
            tableId: String(data.tableId || ''),
            rating: Number(data.rating || 5),
            tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
            comment: String(data.comment || ''),
            hidden: Boolean(data.hidden),
            createdAt: data.createdAt ?? null,
          };
        });
        list.sort((a, b) => {
          const da = toDate(a.createdAt)?.getTime() ?? 0;
          const dbTime = toDate(b.createdAt)?.getTime() ?? 0;
          return dbTime - da;
        });
        setReviews(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'reviews');
        } catch {
          // Keep page resilient
        }
      }
    );

    return () => unsub();
  }, [isTableResolved]);

  // Subscribe directly to Firestore for all orders owned by this customer (source of truth)
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !isTableResolved || !resolvedTableId) {
      setOrders([]);
      setOrdersLoaded(true);
      setOrdersError(false);
      setSessionLost(false);
      return;
    }

    if (!authReady || anonLoading) {
      return;
    }

    if (!user?.uid) {
      setOrders([]);
      setOrdersLoaded(true);
      setOrdersError(Boolean(anonError));
      setSessionLost(Boolean(anonError));
      return;
    }

    let cancelled = false;
    let resolvedFromServer = false;
    initialOrdersLoadedRef.current = false;
    setSessionLost(false);
    setOrdersLoaded(false);
    setOrdersError(false);

    const q = query(collection(db, 'orders'), where('uid', '==', user.uid));

    const mapSnapshotDocs = (docs: { id: string; data: (opts?: { serverTimestamps?: 'estimate' | 'previous' | 'none' }) => Record<string, unknown>; metadata?: { hasPendingWrites?: boolean } }[]): Order[] =>
      docs.map((d) => {
        const data = d.data({ serverTimestamps: 'estimate' });
        if (
          pendingOrderIdsRef.current.has(d.id) &&
          !d.metadata?.hasPendingWrites &&
          data.createdAt
        ) {
          const serverMs = toDate(data.createdAt as Timestamp)?.getTime();
          if (serverMs) {
            applyServerTimestampSample(serverMs);
          }
          pendingOrderIdsRef.current.delete(d.id);
        }
        return {
          id: d.id,
          tableId: String(data.tableId || ''),
          uid: String(data.uid || ''),
          sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
          items: Array.isArray(data.items) ? (data.items as Order['items']) : [],
          note: String(data.note || ''),
          status: (data.status as Order['status']) || 'new',
          payMethod: (data.payMethod === 'cash' || data.payMethod === 'counter'
            ? data.payMethod
            : '') as PayMethod,
          billRequested: Boolean(data.billRequested),
          couponCode: String(data.couponCode || ''),
          createdAt: (data.createdAt as Timestamp | null) ?? null,
          paidAt: (data.paidAt as Timestamp | null) ?? null,
          hasPendingWrites: Boolean(d.metadata?.hasPendingWrites),
        };
      });

    const serverFallbackTimer = setTimeout(() => {
      if (cancelled || resolvedFromServer) return;
      void getDocsFromServer(q)
        .then((serverSnap) => {
          if (cancelled || resolvedFromServer) return;
          resolvedFromServer = true;
          const list = mapSnapshotDocs(serverSnap.docs);
          setOrders(list);
          setOrdersError(false);
          setOrdersLoaded(true);
        })
        .catch(() => {
          if (!cancelled && !resolvedFromServer) {
            setOrdersError(true);
            setOrdersLoaded(true);
          }
        });
    }, 6000);

    const unsub = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => {
        if (snap.metadata.fromCache && snap.empty && isOnlineRef.current) {
          return;
        }
        if (!snap.metadata.fromCache) {
          resolvedFromServer = true;
        }
        const list = mapSnapshotDocs(snap.docs);
        setOrders(list);
        setOrdersError(false);
        setOrdersLoaded(true);
      },
      (err) => {
        resolvedFromServer = true;
        setOrdersError(true);
        setOrdersLoaded(true);
        try {
          handleFirestoreError(err, OperationType.LIST, 'orders');
        } catch {
          // Handled safely
        }
      }
    );

    return () => {
      cancelled = true;
      clearTimeout(serverFallbackTimer);
      unsub();
    };
  }, [
    isTableResolved,
    resolvedTableId,
    user?.uid,
    authReady,
    anonLoading,
    anonError,
    isOnline,
    ordersRetryNonce,
    applyServerTimestampSample,
  ]);

  const handleRetryOrders = useCallback(() => {
    setOrdersError(false);
    if (!user && isFirebaseConfigured) {
      void ensureAnonymousCustomer();
    }
    setOrdersRetryNonce((n) => n + 1);
  }, [user, ensureAnonymousCustomer]);

  // Track whether this customer session already has an unresolved waiter call on this table
  useEffect(() => {
    if (
      !isFirebaseConfigured ||
      !db ||
      !resolvedTableId ||
      !isSessionActive ||
      !activeSessionId ||
      !authReady ||
      !user?.uid
    ) {
      setHasPendingWaiterCall(false);
      return;
    }

    const q = query(collection(db, 'calls'), where('uid', '==', user.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const pending = snap.docs.some((d) => {
          const data = d.data();
          return (
            String(data.tableId || '') === resolvedTableId &&
            data.done === false &&
            (!data.sessionId || String(data.sessionId) === activeSessionId)
          );
        });
        setHasPendingWaiterCall(pending);
      },
      () => {
        // Non-blocking
      }
    );

    return () => unsub();
  }, [resolvedTableId, isSessionActive, activeSessionId, authReady, user?.uid]);

  // Subscribe to kitchenOrders status projections for own active unpaid orders on this table
  const activeCustomerOrderIdsKey = useMemo(
    () =>
      orders
        .filter((o) => o.tableId === resolvedTableId && o.status !== 'paid')
        .map((o) => o.id)
        .sort()
        .join(','),
    [orders, resolvedTableId]
  );

  useEffect(() => {
    if (!isFirebaseConfigured || !db || !user?.uid || !activeCustomerOrderIdsKey) {
      setKitchenStatuses({});
      return;
    }

    const activeIds = activeCustomerOrderIdsKey.split(',').filter(Boolean);
    const unsubs = activeIds.map((orderId) =>
      onSnapshot(
        doc(db, 'kitchenOrders', orderId),
        (snap) => {
          if (!snap.exists()) return;
          const nextStatus = snap.data().status as Order['status'] | undefined;
          if (!nextStatus) return;
          setKitchenStatuses((prev) =>
            prev[orderId] === nextStatus ? prev : { ...prev, [orderId]: nextStatus }
          );
        },
        () => {
          // Non-blocking: orders doc itself remains readable
        }
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [user?.uid, activeCustomerOrderIdsKey]);

  // Merge kitchen projection progress onto customer orders cleanly
  const effectiveOrders = useMemo(() => {
    const rank: Record<Order['status'], number> = {
      new: 0,
      preparing: 1,
      ready: 2,
      served: 3,
      paid: 4,
    };
    return orders.map((order) => {
      if (order.status === 'paid') return order;
      const kStatus = kitchenStatuses[order.id];
      if (kStatus && rank[kStatus] > rank[order.status]) {
        return { ...order, status: kStatus };
      }
      return order;
    });
  }, [orders, kitchenStatuses]);

  // Partition Firestore orders into unpaid Active Orders (current table) and newest-first Order History (paid)
  const { activeOrders, orderHistory } = useMemo(
    () => partitionCustomerOrders(effectiveOrders, resolvedTableId, nowMsRef.current),
    [effectiveOrders, resolvedTableId]
  );

  // Trigger ready/served banners, sound, done timestamps, and post-payment tracking from merged effectiveOrders
  useEffect(() => {
    if (!resolvedTableId || !ordersLoaded || !user?.uid) return;
    const snapNow = nowMsRef.current;
    const newlyPaidIds: string[] = [];

    effectiveOrders.forEach((order) => {
      const prev = prevStatusesRef.current.get(order.id);
      if (
        prev &&
        prev !== order.status &&
        (order.status === 'ready' || order.status === 'served' || order.status === 'paid')
      ) {
        recordOrderDoneTime(order.id, snapNow);
      }
      if (prev && prev !== 'paid' && order.status === 'paid') {
        newlyPaidIds.push(order.id);
      }
      if (
        initialOrdersLoadedRef.current &&
        order.tableId === resolvedTableId &&
        prev &&
        prev !== order.status &&
        (order.status === 'ready' || order.status === 'served')
      ) {
        const msg =
          order.status === 'ready'
            ? `Order #${order.id.slice(-5).toUpperCase()} is ready for Table ${order.tableId}`
            : `Order #${order.id.slice(-5).toUpperCase()} has been served`;
        setStatusBanner(msg);
        playNotificationSound('ready');
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate?.([100, 50, 100]);
        }
      }
    });

    if (newlyPaidIds.length > 0) {
      setPromotedPaidOrderIds((prev) => {
        const merged = new Set(prev);
        let changed = false;
        newlyPaidIds.forEach((id) => {
          if (!merged.has(id)) {
            merged.add(id);
            changed = true;
          }
        });
        return changed ? Array.from(merged) : prev;
      });
    }

    if (!initialOrdersLoadedRef.current) {
      initialOrdersLoadedRef.current = true;
    }

    const nextMap = new Map<string, Order['status']>();
    effectiveOrders.forEach((o) => nextMap.set(o.id, o.status));
    prevStatusesRef.current = nextMap;
  }, [resolvedTableId, user?.uid, ordersLoaded, effectiveOrders]);

  // Ensure wifiGrants/{uid} stays linked to an active unpaid order for authorized dining WiFi
  const activeUnpaidOrderForWifi = activeOrders[0] || null;

  useEffect(() => {
    if (
      !isFirebaseConfigured ||
      !db ||
      !user?.uid ||
      !activeUnpaidOrderForWifi ||
      !isTableResolved ||
      !isSessionActive
    ) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const grantRef = doc(db, 'wifiGrants', user.uid);
        const grantSnap = await getDoc(grantRef);
        const existingOrderId = grantSnap.exists() ? grantSnap.data()?.orderId : null;
        if (!cancelled && existingOrderId !== activeUnpaidOrderForWifi.id) {
          await setDoc(grantRef, {
            uid: user.uid,
            orderId: activeUnpaidOrderForWifi.id,
            tableId: activeUnpaidOrderForWifi.tableId,
            grantedAt: serverTimestamp(),
          });
        }
      } catch {
        // Non-blocking if order just became paid or offline
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.uid, activeUnpaidOrderForWifi, isTableResolved, isSessionActive]);

  const reviewsByOrderRef = useRef(reviewsByOrder);
  reviewsByOrderRef.current = reviewsByOrder;

  // Hydrate persisted ratings & written reviews strictly for the customer's paid orders
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !ordersLoaded) return;

    const paidOrders = effectiveOrders.filter((o) => o.status === 'paid');
    if (paidOrders.length === 0) {
      setReviewsLoaded(true);
      return;
    }

    const paidIds = new Set(paidOrders.map((o) => o.id));
    const currentReviews = { ...reviewsByOrderRef.current };
    const matchedFromPublic: Record<string, Review> = {};
    reviews.forEach((rev) => {
      if (paidIds.has(rev.id) && !currentReviews[rev.id]) {
        currentReviews[rev.id] = rev;
        matchedFromPublic[rev.id] = rev;
        checkedReviewIdsRef.current.add(rev.id);
      }
    });

    if (Object.keys(matchedFromPublic).length > 0) {
      setReviewsByOrder((prev) => ({ ...prev, ...matchedFromPublic }));
    }

    const pendingReviews = paidOrders.filter(
      (o) => !checkedReviewIdsRef.current.has(o.id)
    );
    const pendingRewards = paidOrders.filter(
      (o) =>
        Boolean(currentReviews[o.id]) &&
        !checkedRewardIdsRef.current.has(o.id)
    );

    if (pendingReviews.length === 0 && pendingRewards.length === 0) {
      setReviewsLoaded(true);
      return;
    }

    let cancelled = false;
    void (async () => {
      const loadedReviews: Record<string, Review> = {};
      const loadedCoupons: Record<string, string> = {};

      await Promise.all(
        pendingReviews.map(async (order) => {
          checkedReviewIdsRef.current.add(order.id);
          try {
            const snap = await getDoc(doc(db, 'reviews', order.id));
            if (snap.exists()) {
              const data = snap.data();
              loadedReviews[order.id] = {
                id: snap.id,
                orderId: String(data.orderId || snap.id),
                tableId: String(data.tableId || order.tableId),
                rating: Number(data.rating || 5),
                tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
                comment: String(data.comment || ''),
                couponCode: data.couponCode ? String(data.couponCode) : undefined,
                hidden: Boolean(data.hidden),
                createdAt: (data.createdAt as Timestamp | null) ?? null,
              };
            }
          } catch {
            // Allow retrying on subsequent check if transient network failure occurred
            checkedReviewIdsRef.current.delete(order.id);
          }
        })
      );

      const ordersNeedingRewardLookup = paidOrders.filter(
        (o) =>
          (Boolean(loadedReviews[o.id]) || Boolean(currentReviews[o.id])) &&
          !checkedRewardIdsRef.current.has(o.id)
      );

      await Promise.all(
        ordersNeedingRewardLookup.map(async (order) => {
          checkedRewardIdsRef.current.add(order.id);
          try {
            const rewardSnap = await getDoc(doc(db, 'reviewRewards', order.id));
            if (rewardSnap.exists()) {
              const code = String(rewardSnap.data()?.couponCode || '').trim();
              if (code) {
                loadedCoupons[order.id] = code;
              }
            }
          } catch {
            // Non-blocking: review itself remains hydrated
          }
        })
      );

      if (cancelled) return;

      if (Object.keys(loadedReviews).length > 0) {
        setReviewsByOrder((prev) => ({ ...prev, ...loadedReviews }));
      }
      if (Object.keys(loadedCoupons).length > 0) {
        setRewardCouponsByOrder((prev) => ({ ...prev, ...loadedCoupons }));
      }
      setReviewsLoaded(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [effectiveOrders, ordersLoaded, reviews]);

  const postPaymentOrders = useMemo(
    () =>
      selectPostPaymentOrders({
        orderHistory,
        sessionIds: [
          activeSessionId,
          validSessionId,
          ...Array.from(knownSessionIdsRef.current),
        ],
        promotedOrderIds: new Set(promotedPaidOrderIds),
      }),
    [orderHistory, activeSessionId, validSessionId, promotedPaidOrderIds]
  );

  const menuMap = useMemo(() => {
    const map = new Map<string, MenuItem>();
    menuItems.forEach((m) => map.set(m.id, m));
    return map;
  }, [menuItems]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    menuItems.forEach((m) => set.add(m.category));
    return ['All', ...Array.from(set)];
  }, [menuItems]);

  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      if (activeCategory !== 'All' && item.category !== activeCategory) return false;
      if (dietFilter === 'veg' && !item.isVeg) return false;
      if (dietFilter === 'nonveg' && item.isVeg) return false;
      if (bestsellerOnly && !item.bestseller) return false;
      if (debouncedSearch) {
        const hay = `${item.name} ${item.description} ${item.category}`.toLowerCase();
        if (!hay.includes(debouncedSearch)) return false;
      }
      return true;
    });
  }, [menuItems, activeCategory, dietFilter, bestsellerOnly, debouncedSearch]);

  const cartQtyById = useMemo(() => {
    const map = new Map<string, number>();
    cart.forEach((c) => map.set(c.itemId, c.qty));
    return map;
  }, [cart]);

  const reviewStats = useMemo(() => {
    const total = reviews.length;
    if (total === 0) {
      return { avg: 0, total: 0, counts: [0, 0, 0, 0, 0] };
    }
    const counts = [0, 0, 0, 0, 0];
    let sum = 0;
    reviews.forEach((r) => {
      sum += r.rating;
      const idx = Math.min(5, Math.max(1, Math.round(r.rating))) - 1;
      counts[idx] += 1;
    });
    return {
      avg: Math.round((sum / total) * 10) / 10,
      total,
      counts,
    };
  }, [reviews]);

  const firstAvailableMenuItemId = useMemo(
    () => filteredMenu.find((m) => m.available)?.id ?? null,
    [filteredMenu]
  );

  const hasRequestBillButton = useMemo(
    () => activeOrders.some((o) => o.status !== 'paid' && !o.billRequested),
    [activeOrders]
  );

  const tourSteps = useMemo(
    () =>
      buildCustomerTourSteps({
        hasAvailableMenuItem: Boolean(firstAvailableMenuItemId),
        hasCartItems: cart.length > 0,
        isViewingOrderHistory: customerView === 'history',
        hasRequestBillButton,
        hasLiveOrdersSection: true,
        tableId: resolvedTableId,
      }),
    [firstAvailableMenuItemId, cart.length, customerView, hasRequestBillButton, resolvedTableId]
  );

  // Show welcome tooltip once for first-time customers after table session and menu are ready
  useEffect(() => {
    if (!isTableResolved || !isSessionActive) {
      setTourStage('idle');
      return;
    }
    if (menuLoading || menuFailed || customerView !== 'main' || hasCheckedWelcomeTourRef.current) {
      return;
    }
    hasCheckedWelcomeTourRef.current = true;
    if (!hasCompletedCustomerTour()) {
      setTourStage('welcome');
    }
  }, [isTableResolved, isSessionActive, menuLoading, menuFailed, customerView]);

  const enterTourStep = useCallback((targetId: CustomerTourStepId) => {
    if (targetId === 'checkout') {
      setCustomerView('main');
      setNavMenuOpen(false);
      setCartOpen(true);
    } else if (targetId === 'order-history') {
      setCustomerView('main');
      setCartOpen(false);
      setNavMenuOpen(true);
    } else {
      setCustomerView('main');
      setCartOpen(false);
      setNavMenuOpen(false);
    }
    setTourStepId(targetId);
  }, []);

  const handleStartTour = useCallback(() => {
    if (!isTableResolved || !isSessionActive) return;
    if (tourAdvanceTimerRef.current) {
      clearTimeout(tourAdvanceTimerRef.current);
      tourAdvanceTimerRef.current = null;
    }
    setCustomerView('main');
    setCartOpen(false);
    setNavMenuOpen(false);
    setDetailItem(null);
    setWifiOpen(false);
    if (filteredMenu.length === 0 && menuItems.length > 0) {
      setSearchInput('');
      setActiveCategory('All');
      setDietFilter('all');
      setBestsellerOnly(false);
    }
    setTourStepId('menu');
    setTourStage('active');
  }, [isTableResolved, isSessionActive, filteredMenu.length, menuItems.length]);

  const handleSkipOrFinishTour = useCallback(() => {
    if (tourAdvanceTimerRef.current) {
      clearTimeout(tourAdvanceTimerRef.current);
      tourAdvanceTimerRef.current = null;
    }
    markCustomerTourCompleted();
    setTourStage('idle');
    setNavMenuOpen(false);
    setCartOpen(false);
    setCustomerView('main');
  }, []);

  const handleTourNext = useCallback(() => {
    const idx = tourSteps.findIndex((s) => s.id === tourStepId);
    if (idx === -1 || idx >= tourSteps.length - 1) {
      handleSkipOrFinishTour();
      return;
    }
    enterTourStep(tourSteps[idx + 1].id);
  }, [tourSteps, tourStepId, enterTourStep, handleSkipOrFinishTour]);

  const handleTourBack = useCallback(() => {
    if (tourStepId === 'order-history' && customerView === 'history') {
      enterTourStep('order-history');
      return;
    }
    const idx = tourSteps.findIndex((s) => s.id === tourStepId);
    if (idx <= 0) return;
    enterTourStep(tourSteps[idx - 1].id);
  }, [tourSteps, tourStepId, customerView, enterTourStep]);

  const updateCart = useCallback(
    (item: MenuItem, delta: number, itemNote?: string) => {
      if (!item.available && delta > 0) return;
      setCart((prev) => {
        const existingIdx = prev.findIndex((c) => c.itemId === item.id);
        if (existingIdx === -1) {
          if (delta <= 0) return prev;
          if (prev.length >= 30) {
            showToast('Maximum 30 different items per order.');
            return prev;
          }
          return [
            ...prev,
            {
              itemId: item.id,
              qty: Math.min(20, delta),
              itemNote: itemNote || undefined,
            },
          ];
        }
        const current = prev[existingIdx];
        const nextQty = Math.min(20, current.qty + delta);
        if (nextQty <= 0) {
          return prev.filter((c) => c.itemId !== item.id);
        }
        const updated = [...prev];
        updated[existingIdx] = {
          ...current,
          qty: nextQty,
          itemNote: itemNote !== undefined ? itemNote || undefined : current.itemNote,
        };
        return updated;
      });
      if (
        delta > 0 &&
        tourStateRef.current.stage === 'active' &&
        tourStateRef.current.stepId === 'add-to-cart'
      ) {
        if (tourAdvanceTimerRef.current) clearTimeout(tourAdvanceTimerRef.current);
        tourAdvanceTimerRef.current = setTimeout(() => {
          tourAdvanceTimerRef.current = null;
          if (
            tourStateRef.current.stage === 'active' &&
            tourStateRef.current.stepId === 'add-to-cart'
          ) {
            setTourStepId('cart');
          }
        }, 260);
      }
    },
    [showToast]
  );

  const handleUpdateQtyById = useCallback(
    (itemId: string, delta: number) => {
      const item = menuMap.get(itemId);
      if (item) {
        updateCart(item, delta);
      } else if (delta < 0) {
        setCart((prev) =>
          prev
            .map((c) => (c.itemId === itemId ? { ...c, qty: c.qty + delta } : c))
            .filter((c) => c.qty > 0)
        );
      }
    },
    [menuMap, updateCart]
  );

  const handlePlaceOrder = async () => {
    if (tourStateRef.current.stage === 'active') {
      showToast('Order placement is paused during the guide.');
      return;
    }
    if (
      !isTableResolved ||
      !resolvedTableId ||
      !isSessionActive ||
      !activeSessionId ||
      cart.length === 0 ||
      placingOrderLockRef.current
    ) {
      return;
    }

    const now = Date.now();
    const lastOrder = Number(
      safeStorageGet(getLastOrderStorageKey(resolvedTableId, user?.uid)) || '0'
    );
    if (now < lastOrder + 60000) {
      const left = Math.ceil((lastOrder + 60000 - now) / 1000);
      showToast(`Please wait ${left}s before placing another order.`);
      return;
    }

    if (!isOnline) {
      setFailedOrderBanner(true);
      showToast('You appear offline. Please try again once connected.');
      return;
    }

    placingOrderLockRef.current = true;
    setPlacingOrder(true);
    setFailedOrderBanner(false);
    const cartSnapshot = cart.map((entry) => ({ ...entry }));
    const noteSnapshot = orderNote;
    const couponSnapshot = couponInput;
    let pendingIdToClear: string | null = null;

    try {
      const activeUser = user || (await ensureAnonymousCustomer());
      if (!activeUser) {
        setFailedOrderBanner(true);
        showToast('Something went wrong, please try again.');
        return;
      }

      // Server-side validation of the table session before submitting any order
      const sessionCheck = await verifyActiveTableSessionFromServer({
        sessionId: activeSessionId,
        tableId: resolvedTableId,
        tableCode: validTableCode,
        uid: activeUser.uid,
        nowMs: nowMsRef.current,
      });
      if (!sessionCheck.valid) {
        setCartOpen(false);
        setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
        showToast(EXPIRED_TABLE_SESSION_MESSAGE);
        return;
      }

      const cleanItems = cartSnapshot
        .filter((c) => typeof c.itemId === 'string' && c.itemId.length >= 1 && c.itemId.length <= 128)
        .slice(0, 30)
        .map((c) => ({
          id: c.itemId,
          qty: Math.min(20, Math.max(1, Math.round(c.qty))),
        }));

      if (cleanItems.length === 0) {
        setFailedOrderBanner(true);
        showToast('Please add at least one valid item.');
        return;
      }

      const itemNotes = cartSnapshot
        .filter((c) => c.itemNote)
        .map((c) => {
          const item = menuMap.get(c.itemId);
          return `${item?.name || 'Item'}: ${c.itemNote}`;
        });

      const combinedNote = sanitizeText(
        [noteSnapshot.trim(), ...itemNotes].filter(Boolean).join(' · '),
        300
      );

      const cleanCoupon = sanitizeText(couponSnapshot.toUpperCase(), 32);

      const orderRef = doc(collection(db, 'orders'));
      const orderId = orderRef.id;
      pendingIdToClear = orderId;
      pendingOrderIdsRef.current.add(orderId);

      const batchTimestamp = serverTimestamp();
      const batch = writeBatch(db);
      batch.set(orderRef, {
        tableId: resolvedTableId,
        uid: activeUser.uid,
        sessionId: sessionCheck.sessionId,
        items: cleanItems,
        note: combinedNote,
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: cleanCoupon,
        createdAt: batchTimestamp,
        paidAt: null,
      });
      batch.set(doc(db, 'kitchenOrders', orderId), {
        orderId,
        tableId: resolvedTableId,
        items: cleanItems,
        note: combinedNote,
        status: 'new',
        createdAt: batchTimestamp,
      });
      batch.set(doc(db, 'wifiGrants', activeUser.uid), {
        uid: activeUser.uid,
        orderId,
        tableId: resolvedTableId,
        grantedAt: batchTimestamp,
      });
      await batch.commit();
      pendingIdToClear = null;

      safeStorageSet(
        getLastOrderStorageKey(resolvedTableId, activeUser.uid),
        String(Date.now())
      );
      safeStorageRemove(getCartStorageKey(resolvedTableId, null));
      setCooldownNonce((n) => n + 1);
      setCart([]);
      setOrderNote('');
      setCouponInput('');
      setCartOpen(false);
      setSessionLost(false);
      setDoNotRefreshOpen(true);
      showToast('Order sent.');
    } catch (err) {
      if (pendingIdToClear) {
        pendingOrderIdsRef.current.delete(pendingIdToClear);
      }
      if (isPermissionDeniedError(err)) {
        const freshNowMs = await resyncServerClock().catch(() => nowMsRef.current);
        const recheck = await verifyActiveTableSessionFromServer({
          sessionId: activeSessionId,
          tableId: resolvedTableId,
          tableCode: validTableCode,
          uid: user?.uid || '',
          nowMs: freshNowMs,
        }).catch(() => null);
        if (recheck && !recheck.valid) {
          setCartOpen(false);
          setTourStage('idle');
          setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
          showToast(EXPIRED_TABLE_SESSION_MESSAGE);
          return;
        }
      }
      setFailedOrderBanner(true);
      showToast('Something went wrong, please try again.');
      try {
        handleFirestoreError(err, OperationType.CREATE, 'orders');
      } catch {
        // Logged
      }
    } finally {
      placingOrderLockRef.current = false;
      setPlacingOrder(false);
    }
  };

  const handleCallWaiter = async () => {
    if (tourStateRef.current.stage === 'active') {
      showToast('Waiter call is paused during the guide.');
      return;
    }
    if (
      !isTableResolved ||
      !resolvedTableId ||
      !isSessionActive ||
      !activeSessionId ||
      waiterCooldownSec > 0 ||
      hasPendingWaiterCall ||
      callingWaiter ||
      callWaiterLockRef.current
    ) {
      return;
    }
    if (!isOnline) {
      showToast('Offline — please ask our server for help.');
      return;
    }
    callWaiterLockRef.current = true;
    setCallingWaiter(true);
    try {
      const activeUser = user || (await ensureAnonymousCustomer());
      if (!activeUser) {
        showToast('Something went wrong, please try again.');
        return;
      }
      const sessionCheck = await verifyActiveTableSessionFromServer({
        sessionId: activeSessionId,
        tableId: resolvedTableId,
        tableCode: validTableCode,
        uid: activeUser.uid,
        nowMs: nowMsRef.current,
      });
      if (!sessionCheck.valid) {
        setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
        showToast(EXPIRED_TABLE_SESSION_MESSAGE);
        return;
      }
      await addDoc(collection(db, 'calls'), {
        tableId: resolvedTableId,
        uid: activeUser.uid,
        sessionId: sessionCheck.sessionId,
        done: false,
        createdAt: serverTimestamp(),
      });
      safeStorageSet(
        getLastCallStorageKey(resolvedTableId, activeUser.uid),
        String(Date.now())
      );
      setHasPendingWaiterCall(true);
      setCooldownNonce((n) => n + 1);
      showToast(`Someone will be at Table ${resolvedTableId} shortly.`);
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        const freshNowMs = await resyncServerClock().catch(() => nowMsRef.current);
        const recheck = await verifyActiveTableSessionFromServer({
          sessionId: activeSessionId,
          tableId: resolvedTableId,
          tableCode: validTableCode,
          uid: user?.uid || '',
          nowMs: freshNowMs,
        }).catch(() => null);
        if (recheck && !recheck.valid) {
          setTourStage('idle');
          setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
          showToast(EXPIRED_TABLE_SESSION_MESSAGE);
          return;
        }
      }
      showToast('Something went wrong, please try again.');
      try {
        handleFirestoreError(err, OperationType.CREATE, 'calls');
      } catch {
        // Logged
      }
    } finally {
      callWaiterLockRef.current = false;
      setCallingWaiter(false);
    }
  };

  const handleRequestBill = async (orderId: string, payMethod: Exclude<PayMethod, ''>) => {
    if (tourStateRef.current.stage === 'active') {
      showToast('Bill request is paused during the guide.');
      throw new Error('Guide preview');
    }
    if (requestBillLockRef.current) return;
    if (!isOnline) {
      showToast('Offline — please check your connection.');
      throw new Error('Offline');
    }
    if (!isSessionActive || !activeSessionId || !user?.uid) {
      setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
      showToast(EXPIRED_TABLE_SESSION_MESSAGE);
      throw new Error(EXPIRED_TABLE_SESSION_MESSAGE);
    }
    requestBillLockRef.current = true;
    const prevOrder = orders.find((o) => o.id === orderId);
    try {
      const sessionCheck = await verifyActiveTableSessionFromServer({
        sessionId: activeSessionId,
        tableId: resolvedTableId,
        tableCode: validTableCode,
        uid: user.uid,
        nowMs: nowMsRef.current,
      });
      if (!sessionCheck.valid) {
        setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
        showToast(EXPIRED_TABLE_SESSION_MESSAGE);
        throw new Error(EXPIRED_TABLE_SESSION_MESSAGE);
      }

      setOrders((prev) =>
        prev.map((o) =>
          o.id === orderId ? { ...o, billRequested: true, payMethod } : o
        )
      );
      showToast(
        payMethod === 'counter'
          ? 'Bill requested · Pay at counter.'
          : 'Bill requested · Cash at table.'
      );
      await updateDoc(doc(db, 'orders', orderId), {
        billRequested: true,
        payMethod,
      });
    } catch (err) {
      if (prevOrder) {
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? {
                  ...o,
                  billRequested: prevOrder.billRequested,
                  payMethod: prevOrder.payMethod,
                }
              : o
          )
        );
      }
      if (isPermissionDeniedError(err)) {
        const freshNowMs = await resyncServerClock().catch(() => nowMsRef.current);
        const recheck = await verifyActiveTableSessionFromServer({
          sessionId: activeSessionId,
          tableId: resolvedTableId,
          tableCode: validTableCode,
          uid: user.uid,
          nowMs: freshNowMs,
        }).catch(() => null);
        if (recheck && !recheck.valid) {
          setTourStage('idle');
          setTableSession({ status: 'expired', message: EXPIRED_TABLE_SESSION_MESSAGE });
          showToast(EXPIRED_TABLE_SESSION_MESSAGE);
          throw err;
        }
      }
      if (!(err instanceof Error && err.message === EXPIRED_TABLE_SESSION_MESSAGE)) {
        showToast('Something went wrong, please try again.');
      }
      try {
        handleFirestoreError(err, OperationType.UPDATE, `orders/${orderId}`);
      } catch {
        // Logged
      }
      throw err;
    } finally {
      requestBillLockRef.current = false;
    }
  };

  const handleSubmitReview = async (
    order: Order,
    rating: number,
    comment: string
  ): Promise<void> => {
    if (!isOnline) {
      showToast('Offline — please check your connection.');
      throw new Error('Offline — please check your connection.');
    }
    const activeUser = user || (await ensureAnonymousCustomer());
    const validation = validateRatingSubmission({
      order,
      actorUid: activeUser?.uid,
      existingReview: reviewsByOrder[order.id],
      rating,
      comment,
    });
    if (!validation.valid || !activeUser) {
      const msg = validation.valid
        ? 'Could not submit your rating right now.'
        : validation.message;
      showToast(msg);
      throw new Error(msg);
    }

    const couponCode = generateCouponCode();
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'reviews', order.id), {
        orderId: order.id,
        tableId: order.tableId,
        rating: validation.rating,
        tags: [],
        comment: validation.comment,
        hidden: false,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'reviewRewards', order.id), {
        orderId: order.id,
        uid: activeUser.uid,
        tableId: order.tableId,
        couponCode,
        createdAt: serverTimestamp(),
      });
      await batch.commit();

      checkedReviewIdsRef.current.add(order.id);
      checkedRewardIdsRef.current.add(order.id);
      setReviewsByOrder((prev) => ({
        ...prev,
        [order.id]: {
          id: order.id,
          orderId: order.id,
          tableId: order.tableId,
          rating: validation.rating,
          tags: [],
          comment: validation.comment,
          hidden: false,
          createdAt: null,
        },
      }));
      setRewardCouponsByOrder((prev) => ({
        ...prev,
        [order.id]: couponCode,
      }));
      showToast('Thank you for rating your meal.');
    } catch (err) {
      // Check if another tab/device already wrote a single review for this order
      try {
        const existingSnap = await getDocFromServer(doc(db, 'reviews', order.id));
        if (existingSnap.exists()) {
          const data = existingSnap.data();
          checkedReviewIdsRef.current.add(order.id);
          setReviewsByOrder((prev) => ({
            ...prev,
            [order.id]: {
              id: existingSnap.id,
              orderId: String(data.orderId || existingSnap.id),
              tableId: String(data.tableId || order.tableId),
              rating: Number(data.rating || validation.rating),
              tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
              comment: String(data.comment || ''),
              couponCode: data.couponCode ? String(data.couponCode) : undefined,
              hidden: Boolean(data.hidden),
              createdAt: (data.createdAt as Timestamp | null) ?? null,
            },
          }));
          showToast('You have already rated this meal.');
          return;
        }
      } catch {
        // Proceed with error handling
      }

      showToast('Could not submit your rating right now.');
      try {
        handleFirestoreError(err, OperationType.CREATE, `reviews/${order.id}`);
      } catch {
        // Structured error logged
      }
      throw new Error('Could not submit your rating right now. Please try again.');
    }
  };

  const hasValidMaps = isValidGoogleMapsUrl(settings.mapsLink);
  const hasValidReview = isValidGoogleReviewUrl(settings.reviewLink);
  const safePhone = settings.phone.replace(/[^+\d()\s-]/g, '').trim();

  // Calm "Scan the QR code on your table" screen when ?table= is absent
  if (!rawTableParam) {
    return (
      <div className="min-h-screen flex flex-col bg-white dark:bg-black text-black dark:text-white">
        <OfflineBanner />
        <div className="px-4 pt-4 flex justify-end pt-safe">
          <ThemeToggle compact />
        </div>
        <main className="flex-1 flex flex-col items-center justify-center px-6 py-12 text-center">
          <div className="max-w-md w-full space-y-6">
            <div className="flex justify-center">
              <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="lg" />
            </div>
            <div className="space-y-2">
              <h1 className="text-3xl font-semibold tracking-tight">{settings.name}</h1>
              {settings.tagline && (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">
                  {settings.tagline}
                </p>
              )}
            </div>

            <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 p-8 space-y-4">
              <div className="mx-auto h-12 w-12 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black flex items-center justify-center">
                <QrCode className="h-5 w-5" strokeWidth={1.5} />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-lg font-semibold tracking-tight">
                  Scan the QR code on your table
                </h2>
                <p className="text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
                  Point your phone camera at the QR stand at your table to view the menu and order directly.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              {hasValidMaps && (
                <a
                  href={settings.mapsLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="spring-transition min-h-[44px] px-5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                >
                  <MapPin className="h-3.5 w-3.5" />
                  <span>Find us / Get directions</span>
                </a>
              )}
              {safePhone && (
                <a
                  href={`tel:${safePhone}`}
                  className="spring-transition min-h-[44px] px-5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                >
                  <Phone className="h-3.5 w-3.5" />
                  <span>{settings.phone}</span>
                </a>
              )}
            </div>
          </div>
        </main>
        <footer className="px-6 pb-6 pt-2 text-center text-xs text-neutral-400">
          <a
            href="/privacy"
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                e.preventDefault();
                navigate('/privacy');
              }
            }}
            className="hover:text-black dark:hover:text-white transition-colors"
          >
            Privacy
          </a>
        </footer>
      </div>
    );
  }

  // Block menu and checkout completely until random table code resolves AND table session is active
  if (!isTableResolved || !isSessionActive) {
    const isCodeInvalid = !isTableResolved && tableLookup.status === 'invalid';
    const isSessionExpired = isTableResolved && tableSession.status === 'expired';
    const isSessionError = isTableResolved && tableSession.status === 'error';
    const isBlocked = isCodeInvalid || isSessionExpired || isSessionError;
    const canRetry =
      (isCodeInvalid && tableLookup.reason === 'unavailable' && Boolean(validTableCode)) ||
      isSessionError;

    const heading = isCodeInvalid
      ? 'Invalid table QR code'
      : isSessionExpired
      ? 'Table session expired'
      : isSessionError
      ? 'Could not open table'
      : 'Opening your table';

    const bodyMessage = isCodeInvalid
      ? tableLookup.message
      : isSessionExpired
      ? EXPIRED_TABLE_SESSION_MESSAGE
      : isSessionError
      ? tableSession.message
      : 'Matching your QR code to your table so your order goes straight to the kitchen.';

    const showPostPaymentExpiredContent =
      isSessionExpired && Boolean(user?.uid) && orderHistory.length > 0;

    return (
      <div className="min-h-screen flex flex-col bg-white dark:bg-black text-black dark:text-white">
        <OfflineBanner />
        <div className="px-4 pt-4 flex justify-end pt-safe">
          <ThemeToggle compact />
        </div>
        <main
          className={`flex-1 flex flex-col items-center px-4 sm:px-6 py-8 sm:py-12 ${
            showPostPaymentExpiredContent ? 'justify-start' : 'justify-center'
          }`}
        >
          <div className="max-w-md w-full space-y-6 text-center">
            <div className="flex justify-center">
              <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="lg" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-2xl font-semibold tracking-tight">{settings.name}</h1>
            </div>

            <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 p-8 space-y-4">
              <div className="mx-auto h-12 w-12 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black flex items-center justify-center">
                {isBlocked ? (
                  <ShieldAlert className="h-5 w-5" strokeWidth={1.6} />
                ) : (
                  <QrCode className="h-5 w-5 animate-pulse" strokeWidth={1.5} />
                )}
              </div>

              {isBlocked ? (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold tracking-tight">{heading}</h2>
                    <p className="text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
                      {bodyMessage}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {canRetry && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isCodeInvalid) {
                            setLookupRetryNonce((n) => n + 1);
                          } else {
                            setSessionRetryNonce((n) => n + 1);
                          }
                        }}
                        className="spring-transition min-h-[42px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1.5 active:scale-[0.98]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Try again</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate('/', true)}
                      className="spring-transition min-h-[42px] px-5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      <span>Scan QR again</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <h2 className="text-lg font-semibold tracking-tight">{heading}</h2>
                  <p className="text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    {bodyMessage}
                  </p>
                </div>
              )}
            </div>
          </div>

          {showPostPaymentExpiredContent && (
            <div className="max-w-3xl w-full mt-8 space-y-6 text-left">
              {expiredHistoryOpen ? (
                <CustomerOrderHistory
                  orders={orderHistory}
                  menuMap={menuMap}
                  reviewsByOrder={reviewsByOrder}
                  rewardCouponsByOrder={rewardCouponsByOrder}
                  reviewsLoaded={reviewsLoaded}
                  ordersLoaded={ordersLoaded}
                  ordersError={ordersError}
                  backLabel="Back"
                  onRetryOrders={handleRetryOrders}
                  onSubmitReview={handleSubmitReview}
                  onBack={() => setExpiredHistoryOpen(false)}
                />
              ) : (
                <>
                  {postPaymentOrders.length > 0 && (
                    <section aria-label="Rate Your Meal" className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="text-base font-semibold tracking-tight">
                            Post-Payment Feedback
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Your meal has been marked paid. Thank you for dining with us.
                          </p>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {postPaymentOrders.map((order) => (
                          <MealRatingCard
                            key={order.id}
                            order={order}
                            review={reviewsByOrder[order.id]}
                            rewardCoupon={rewardCouponsByOrder[order.id]}
                            reviewsLoaded={reviewsLoaded}
                            variant="standalone"
                            totalAmount={computeOrderTotal(order.items, menuMap).total}
                            onSubmitReview={handleSubmitReview}
                          />
                        ))}
                      </div>
                    </section>
                  )}

                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={() => setExpiredHistoryOpen(true)}
                      className="spring-transition min-h-[40px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      <span>Order History ({orderHistory.length})</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </main>
      </div>
    );
  }

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-white dark:bg-black text-black dark:text-white pb-28">
      <OfflineBanner />

      {/* In-website Ready / Served notification banner */}
      <AnimatePresence initial={false}>
        {statusBanner && (
          <motion.div
            key="customer-status-banner"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.22, ease: APPLE_EASE }}
            className="bg-black text-white dark:bg-white dark:text-black px-4 py-3 text-sm font-medium flex items-center justify-between gap-4 border-b border-neutral-800 dark:border-neutral-200"
          >
            <div className="flex items-center gap-2.5">
              <span className="h-2 w-2 rounded-full live-dot shrink-0" />
              <span>{statusBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              aria-label="Dismiss order alert"
              className="p-1 opacity-75 hover:opacity-100 spring-transition active:scale-90"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Frosted Sticky Header */}
      <header className="sticky top-0 z-30 backdrop-blur-xl bg-white/85 dark:bg-black/85 border-b border-neutral-200/80 dark:border-neutral-800/80 pt-safe">
        <div className="max-w-5xl mx-auto px-3 sm:px-6 py-3">
          <div className="flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
              <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <h1 className="text-sm sm:text-lg font-semibold tracking-tight truncate">
                    {settings.name}
                  </h1>
                  <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400 whitespace-nowrap shrink-0">
                    · T{resolvedTableId}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  {settings.tagline && (
                    <span className="truncate hidden sm:inline">{settings.tagline}</span>
                  )}
                  {reviewStats.total > 0 && (
                    <a
                      href="#guest-reviews"
                      className="inline-flex items-center gap-1 text-black dark:text-white font-medium whitespace-nowrap shrink-0"
                    >
                      <Star className="h-3 w-3 fill-current" />
                      <span className="tabular-nums">{reviewStats.avg}</span>
                      <span className="text-neutral-500 dark:text-neutral-400 tabular-nums">
                        ({reviewStats.total})
                      </span>
                    </a>
                  )}
                </div>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <button
                type="button"
                data-tour="call-waiter-btn"
                disabled={waiterCooldownSec > 0 || hasPendingWaiterCall || callingWaiter}
                onClick={() => void handleCallWaiter()}
                className="spring-transition min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95 disabled:opacity-60 whitespace-nowrap"
              >
                <Bell className="h-3.5 w-3.5" />
                <span className="tabular-nums">
                  {hasPendingWaiterCall
                    ? 'Waiter notified'
                    : waiterCooldownSec > 0
                    ? formatCountdown(waiterCooldownSec)
                    : 'Call waiter'}
                </span>
              </button>

              {(settings.wifiName || settings.wifiPass) && (
                <button
                  type="button"
                  onClick={() => setWifiOpen(true)}
                  aria-label="WiFi details"
                  className="spring-transition min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] px-2 sm:px-3 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">WiFi</span>
                </button>
              )}

              {hasValidMaps && (
                <a
                  href={settings.mapsLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Find us and get directions"
                  className="spring-transition min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] px-2 sm:px-3 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <MapPin className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Directions</span>
                </a>
              )}

              {safePhone && (
                <a
                  href={`tel:${safePhone}`}
                  aria-label={`Call ${settings.name}`}
                  className="spring-transition hidden sm:inline-flex min-h-[40px] min-w-[40px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <Phone className="h-3.5 w-3.5" />
                </a>
              )}

              <ThemeToggle compact />

              {/* Three-line Hamburger Menu */}
              <div ref={navMenuRef} className="relative">
                <button
                  type="button"
                  data-tour="nav-menu-trigger"
                  onClick={() =>
                    setNavMenuOpen((open) => {
                      const next = !open;
                      if (
                        next &&
                        tourStateRef.current.stage === 'active' &&
                        tourStateRef.current.stepId === 'menu-trigger'
                      ) {
                        setTourStepId('order-history');
                      }
                      return next;
                    })
                  }
                  aria-label="Open menu"
                  aria-expanded={navMenuOpen}
                  aria-haspopup="menu"
                  className="spring-transition min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-black dark:text-white inline-flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  {navMenuOpen ? (
                    <X className="h-4 w-4" strokeWidth={1.75} />
                  ) : (
                    <Menu className="h-4 w-4" strokeWidth={1.75} />
                  )}
                </button>

                <AnimatePresence>
                  {navMenuOpen && (
                    <motion.div
                      key="customer-hamburger-menu"
                      role="menu"
                      aria-label="Guest navigation"
                      initial={{ opacity: 0, y: -6, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.96 }}
                      transition={{ duration: 0.16, ease: APPLE_EASE }}
                      className="absolute right-0 mt-2 w-60 rounded-[20px] border border-neutral-200 dark:border-neutral-800 bg-white/95 dark:bg-neutral-950/95 backdrop-blur-xl shadow-2xl p-1.5 space-y-1 z-50"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setCustomerView('main');
                          setNavMenuOpen(false);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className={`w-full min-h-[42px] px-3 rounded-[14px] text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                          customerView === 'main'
                            ? 'bg-black text-white dark:bg-white dark:text-black'
                            : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <UtensilsCrossed className="h-3.5 w-3.5" />
                          <span>Live Orders & Menu</span>
                        </span>
                        {activeOrders.length > 0 && (
                          <span className="tabular-nums text-[11px] opacity-80">
                            {activeOrders.length}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        data-tour="order-history-menuitem"
                        onClick={() => {
                          setCustomerView('history');
                          setNavMenuOpen(false);
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        className={`w-full min-h-[42px] px-3 rounded-[14px] text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                          customerView === 'history'
                            ? 'bg-black text-white dark:bg-white dark:text-black'
                            : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Clock className="h-3.5 w-3.5" />
                          <span>Order History</span>
                        </span>
                        {orderHistory.length > 0 && (
                          <span className="tabular-nums text-[11px] opacity-80">
                            {orderHistory.length}
                          </span>
                        )}
                      </button>

                      <div className="my-1 border-t border-neutral-100 dark:border-neutral-900" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleStartTour}
                        className="w-full min-h-[40px] px-3 rounded-[14px] text-xs font-medium flex items-center gap-2 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-900 hover:text-black dark:hover:text-white transition-colors"
                      >
                        <HelpCircle className="h-3.5 w-3.5" />
                        <span>How to use?</span>
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 space-y-10">
        {customerView === 'history' ? (
          <CustomerOrderHistory
            orders={orderHistory}
            menuMap={menuMap}
            reviewsByOrder={reviewsByOrder}
            rewardCouponsByOrder={rewardCouponsByOrder}
            reviewsLoaded={reviewsLoaded}
            ordersLoaded={ordersLoaded}
            ordersError={ordersError}
            onRetryOrders={handleRetryOrders}
            onSubmitReview={handleSubmitReview}
            onBack={() => {
              setCustomerView('main');
              if (
                tourStateRef.current.stage === 'active' &&
                tourStateRef.current.stepId === 'order-history'
              ) {
                setTourStepId('call-waiter');
              }
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        ) : (
          <>
            {/* Friendly non-technical notice if guest session could not start */}
            {anonError && (
              <div className="rounded-[20px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 p-4 text-xs text-neutral-700 dark:text-neutral-300">
                Ordering is momentarily unavailable. Please try again or ask our server for help.
              </div>
            )}

            {/* Offline / Failed Order Retry Banner */}
            {failedOrderBanner && cart.length > 0 && (
              <div className="rounded-[20px] border border-black dark:border-white bg-neutral-50 dark:bg-neutral-950 p-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  Your order could not be sent. Your selection is saved.
                </p>
                <button
                  type="button"
                  onClick={() => void handlePlaceOrder()}
                  disabled={placingOrder}
                  className="min-h-[40px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retry order</span>
                </button>
              </div>
            )}

            {/* Live Orders (unpaid orders only) */}
            <OrderTracker
              orders={activeOrders}
              menuMap={menuMap}
              settings={settings}
              nowMs={nowMs}
              ordersLoaded={ordersLoaded}
              ordersError={ordersError}
              sessionLost={sessionLost || Boolean(anonError)}
              hasOrderHistory={orderHistory.length > 0}
              tablePaymentDue={isCustomerTablePaymentDue(activeOrders)}
              onRetryOrders={handleRetryOrders}
              onRequestBill={handleRequestBill}
            />

            {/* Post-Payment Meal Rating Section (strictly for paid orders from this visit) */}
            {postPaymentOrders.length > 0 && (
              <section aria-label="Rate Your Meal" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold tracking-tight">
                    Rate Your Meal
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerView('history');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:text-black dark:hover:text-white transition-colors"
                  >
                    Order History
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {postPaymentOrders.map((order) => (
                    <MealRatingCard
                      key={order.id}
                      order={order}
                      review={reviewsByOrder[order.id]}
                      rewardCoupon={rewardCouponsByOrder[order.id]}
                      reviewsLoaded={reviewsLoaded}
                      variant="standalone"
                      totalAmount={computeOrderTotal(order.items, menuMap).total}
                      onSubmitReview={handleSubmitReview}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Menu Search, Categories, and Filters */}
        <section aria-label="Menu" className="space-y-5">
          <div data-tour="menu-browse" className="space-y-3">
            <div className="relative">
              <Search className="h-4 w-4 text-neutral-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search dishes, ingredients, or categories..."
                className="w-full min-h-[46px] pl-11 pr-4 rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white transition-colors"
              />
            </div>

            {/* Category Rail + Filter Chips */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 sm:pb-0">
                {categories.map((cat) => {
                  const active = activeCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setActiveCategory(cat)}
                      className={`relative spring-transition active:scale-[0.97] min-h-[40px] px-4 rounded-full text-xs font-medium whitespace-nowrap shrink-0 border ${
                        active
                          ? 'border-transparent text-white dark:text-black'
                          : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:text-black dark:hover:text-white'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="customer-category-pill"
                          transition={APPLE_SPRING}
                          className="absolute inset-0 rounded-full bg-black dark:bg-white"
                        />
                      )}
                      <span className="relative z-10">{cat}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {(
                  [
                    { id: 'veg', label: 'Veg' },
                    { id: 'nonveg', label: 'Non-veg' },
                  ] as const
                ).map((chip) => {
                  const active = dietFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setDietFilter(active ? 'all' : chip.id)}
                      className={`spring-transition active:scale-[0.96] min-h-[38px] px-3.5 rounded-full text-xs font-medium border whitespace-nowrap ${
                        active
                          ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                          : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setBestsellerOnly((b) => !b)}
                  className={`spring-transition active:scale-[0.96] min-h-[38px] px-3.5 rounded-full text-xs font-medium border whitespace-nowrap ${
                    bestsellerOnly
                      ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                      : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400'
                  }`}
                >
                  Bestseller
                </button>
              </div>
            </div>
          </div>

          {/* Menu Grid */}
          {menuLoading ? (
            <MenuSkeletonGrid />
          ) : menuFailed ? (
            <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-8 text-center space-y-2">
              <p className="text-sm font-medium">Something went wrong, please try again</p>
              <p className="text-xs text-neutral-500">
                Menu could not load right now. Please ask our server for help if this continues.
              </p>
            </div>
          ) : filteredMenu.length === 0 ? (
            <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-10 text-center space-y-3">
              <p className="text-base font-medium">
                {menuItems.length === 0
                  ? 'Menu is being prepared'
                  : 'No dishes match your filters'}
              </p>
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                {menuItems.length === 0
                  ? 'Dishes will appear here shortly.'
                  : 'Try clearing your search or dietary filters.'}
              </p>
              {menuItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setActiveCategory('All');
                    setDietFilter('all');
                    setBestsellerOnly(false);
                  }}
                  className="min-h-[42px] px-5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <motion.div
              key={`${activeCategory}-${dietFilter}-${bestsellerOnly}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: APPLE_EASE }}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5"
            >
              {filteredMenu.map((item, idx) => (
                <MenuCard
                  key={item.id}
                  item={item}
                  staggerIndex={idx}
                  isTourAddTarget={item.id === firstAvailableMenuItemId}
                  qtyInCart={cartQtyById.get(item.id) || 0}
                  onAdd={updateCart}
                  onOpenDetail={setDetailItem}
                />
              ))}
            </motion.div>
          )}
        </section>

        {/* What our guests say */}
        <section
          id="guest-reviews"
          aria-label="Guest reviews"
          className="border-t border-neutral-200 dark:border-neutral-800 pt-10 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">What our guests say</h2>
              <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
                Verified dining feedback from recent tables.
              </p>
            </div>
            {hasValidReview && (
              <a
                href={settings.reviewLink}
                target="_blank"
                rel="noopener noreferrer"
                className="spring-transition min-h-[42px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 self-start sm:self-auto"
              >
                Rate us on Google
              </a>
            )}
          </div>

          {reviews.length === 0 ? (
            <div className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-8 text-center">
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                No guest reviews yet. Your feedback after dining appears here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Rating Summary & Distribution */}
              <div className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-4 self-start">
                <div className="flex items-baseline gap-3">
                  <span className="text-4xl font-semibold tracking-tight tabular-nums">
                    {reviewStats.avg}
                  </span>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    <div className="flex items-center gap-0.5 text-black dark:text-white mb-0.5">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          className="h-3.5 w-3.5"
                          fill={s <= Math.round(reviewStats.avg) ? 'currentColor' : 'none'}
                        />
                      ))}
                    </div>
                    <span className="tabular-nums">{reviewStats.total} reviews</span>
                  </div>
                </div>

                <div className="space-y-2">
                  {[5, 4, 3, 2, 1].map((star) => {
                    const count = reviewStats.counts[star - 1];
                    const pct = reviewStats.total ? (count / reviewStats.total) * 100 : 0;
                    return (
                      <div key={star} className="flex items-center gap-2.5 text-xs">
                        <span className="w-3 tabular-nums text-neutral-500">{star}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
                          <motion.div
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: pct / 100 }}
                            transition={{ duration: 0.45, ease: APPLE_EASE }}
                            style={{ transformOrigin: 'left' }}
                            className="h-full w-full bg-black dark:bg-white rounded-full"
                          />
                        </div>
                        <span className="w-6 text-right tabular-nums text-neutral-500">
                          {count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Latest 10 Reviews */}
              <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
                {reviews.slice(0, 10).map((rev) => (
                  <article
                    key={rev.id}
                    className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                        Guest, Table {rev.tableId}
                      </span>
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            className="h-3 w-3"
                            fill={s <= rev.rating ? 'currentColor' : 'none'}
                          />
                        ))}
                      </div>
                    </div>
                    {rev.comment && (
                      <p className="text-sm text-neutral-700 dark:text-neutral-300 leading-relaxed">
                        {rev.comment}
                      </p>
                    )}
                    {rev.tags.length > 0 && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        {rev.tags.join(' · ')}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}
        </section>

        <footer className="pt-6 pb-8 border-t border-neutral-100 dark:border-neutral-900 flex flex-wrap items-center justify-between gap-4 text-xs text-neutral-400">
          <span>{settings.name}</span>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={handleStartTour}
              className="hover:text-black dark:hover:text-white transition-colors"
            >
              How to use?
            </button>
            <a
              href="/privacy"
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                  e.preventDefault();
                  navigate('/privacy');
                }
              }}
              className="hover:text-black dark:hover:text-white transition-colors"
            >
              Privacy
            </a>
            {hasValidMaps && (
              <a
                href={settings.mapsLink}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-black dark:hover:text-white transition-colors"
              >
                Find us / Get directions
              </a>
            )}
          </div>
        </footer>
          </>
        )}
      </main>

      {/* Floating Cart Bar & Modals */}
      {customerView === 'main' && (
        <FloatingCartBar
          cart={cart}
          menuMap={menuMap}
          onOpen={() => {
            setCartOpen(true);
            if (
              tourStateRef.current.stage === 'active' &&
              tourStateRef.current.stepId === 'cart'
            ) {
              setTourStepId('checkout');
            }
          }}
        />
      )}

      <CartModal
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        cart={cart}
        menuMap={menuMap}
        tableId={resolvedTableId}
        orderNote={orderNote}
        couponCode={couponInput}
        cooldownSec={orderCooldownSec}
        submitting={placingOrder}
        onChangeOrderNote={setOrderNote}
        onChangeCouponCode={setCouponInput}
        onUpdateQty={handleUpdateQtyById}
        onPlaceOrder={handlePlaceOrder}
      />

      <ItemDetailSheet
        item={detailItem}
        onClose={() => setDetailItem(null)}
        onAddToCart={(item, qty, note) => updateCart(item, qty, note)}
      />

      {/* WiFi Sheet */}
      <AnimatePresence>
        {wifiOpen && (
          <motion.div
            key="wifi-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
            onClick={() => setWifiOpen(false)}
          >
            <motion.div
              key="wifi-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Guest WiFi"
              initial={{ opacity: 0, y: 28, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full sm:max-w-sm rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold tracking-tight">Guest WiFi</h3>
                <button
                  type="button"
                  onClick={() => setWifiOpen(false)}
                  aria-label="Close WiFi details"
                  className="h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center active:scale-95 spring-transition"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-3">
                <div className="rounded-[16px] border border-neutral-200 dark:border-neutral-800 p-3.5">
                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400">Network name</p>
                  <p className="text-sm font-medium mt-0.5">{settings.wifiName || 'Not set'}</p>
                </div>
                <div className="rounded-[16px] border border-neutral-200 dark:border-neutral-800 p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">Password</p>
                    <p className="text-sm font-medium mt-0.5 truncate">
                      {settings.wifiPass || 'No password'}
                    </p>
                  </div>
                  {settings.wifiPass && (
                    <button
                      type="button"
                      onClick={() => {
                        const clip = navigator.clipboard;
                        if (!clip?.writeText) {
                          showToast('Copy unavailable in this browser.');
                          return;
                        }
                        void clip
                          .writeText(settings.wifiPass)
                          .then(() => {
                            setCopiedWifi(true);
                            setTimeout(() => setCopiedWifi(false), 2000);
                          })
                          .catch(() => {
                            showToast('Could not copy WiFi password.');
                          });
                      }}
                      className="spring-transition active:scale-[0.97] min-h-[40px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                    >
                      <AnimatePresence mode="wait" initial={false}>
                        {copiedWifi ? (
                          <motion.span
                            key="wifi-copied"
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
                            key="wifi-copy"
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
                      <span>{copiedWifi ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Do-Not-Refresh Popup shown after placing an order */}
      <AnimatePresence>
        {doNotRefreshOpen && (
          <motion.div
            key="order-sent-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => setDoNotRefreshOpen(false)}
          >
            <motion.div
              key="order-sent-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Order tracking notice"
              initial={{ opacity: 0, y: 24, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.97 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full max-w-[calc(100vw-2rem)] sm:max-w-md rounded-[24px] bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl space-y-4 pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3">
                <motion.div
                  initial={{ scale: 0.7, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={APPLE_SHEET_SPRING}
                  className="h-9 w-9 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center shrink-0"
                >
                  <AnimatedCheckmark className="h-4 w-4" />
                </motion.div>
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full live-dot shrink-0" />
                  <h3 className="text-lg font-semibold tracking-tight">Order sent to kitchen</h3>
                </div>
              </div>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                Please do not refresh or close this page until your order reaches your table. Your order status updates here live.
              </p>
              <button
                type="button"
                onClick={() => setDoNotRefreshOpen(false)}
                className="spring-transition w-full min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98]"
              >
                Got it
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* In-Website Interactive Customer Onboarding Tour */}
      <WelcomeTourTooltip
        visible={tourStage === 'welcome' && customerView === 'main' && !cartOpen && !detailItem}
        restaurantName={settings.name}
        hasFloatingCartBar={customerView === 'main' && cart.length > 0}
        onStart={handleStartTour}
        onSkip={() => {
          markCustomerTourCompleted();
          setTourStage('idle');
        }}
      />

      <CustomerOnboardingTour
        active={tourStage === 'active'}
        steps={tourSteps}
        currentStepId={tourStepId}
        onNext={handleTourNext}
        onBack={handleTourBack}
        onSkip={handleSkipOrFinishTour}
        onProtectedTap={(msg) => showToast(msg)}
      />
    </div>
  );
}
