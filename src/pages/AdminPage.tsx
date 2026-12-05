import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BarChart3,
  Bell,
  ChefHat,
  Clock,
  LayoutGrid,
  LogOut,
  QrCode,
  Receipt,
  Settings as SettingsIcon,
  Star,
  UtensilsCrossed,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useSyncedClock } from '../context/ClockContext';
import { useSettings } from '../context/SettingsContext';
import { useWakeLock } from '../hooks/useWakeLock';
import { logOwnerAction } from '../lib/auditLog';
import { normalizeRetentionDays, runDailyCleanupIfNeeded } from '../lib/cleanup';
import { runSafeOwnerMigration } from '../lib/migration';
import {
  applyDailyStatsIncrement,
  computeDailyStatsDelta,
  toLocalDateKey,
  type DailyStatsDelta,
} from '../lib/dailyStats';
import {
  derivePaymentDueTables,
  PAYMENT_DUE_REALERT_INTERVAL_MS,
  seedPaymentDueSince,
  type PaymentDueTable,
} from '../lib/paymentDue';
import { dedupeAndSortLiveOrdersNewestFirst } from '../lib/liveOrderSort';
import { groupActiveOrdersByTable } from '../lib/tableGrouping';
import {
  recordPaymentActivityOnTableSessions,
  revertPaymentActivityOnTableSessions,
} from '../lib/tableSessions';
import { STAFF_BASE_PATH, useRouter } from '../lib/router';
import {
  computeOrderTotal,
  formatINR,
  isAudioAlertsUnlocked,
  playNotificationSound,
  recordOrderDoneTime,
  toDate,
  unlockAudioAlerts,
} from '../lib/utils';
import type { MenuItem, Order, PayMethod, Review, WaiterCall } from '../types';
import {
  BrandLogo,
  OfflineBanner,
  PWAInstallButton,
  ThemeToggle,
  useToast,
} from '../components/ui/Common';
import { APPLE_EASE, APPLE_SPRING } from '../components/ui/MotionPrimitives';
import { StaffAccessGate } from '../components/staff/StaffAccessGate';
import { AdminLiveTab } from '../components/admin/AdminLiveTab';
import {
  PaymentConfirmModal,
  PaymentDueAlertStack,
  PaymentUndoSnackbar,
  UnpaidServedListModal,
} from '../components/admin/PaymentDueModal';
import { WaiterCallPopupStack } from '../components/admin/WaiterCallPopup';
import { AdminHistoryTab } from '../components/admin/AdminHistoryTab';
import { AdminMenuTab } from '../components/admin/AdminMenuTab';
import { AdminTablesQRTab } from '../components/admin/AdminTablesQRTab';
import { AdminSalesTab } from '../components/admin/AdminSalesTab';
import { AdminReviewsTab } from '../components/admin/AdminReviewsTab';
import { AdminSettingsTab } from '../components/admin/AdminSettingsTab';

type AdminTab = 'live' | 'history' | 'menu' | 'tables' | 'sales' | 'reviews' | 'settings';

const NAV_ITEMS: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'live', label: 'Live', icon: LayoutGrid },
  { id: 'history', label: 'History', icon: Clock },
  { id: 'menu', label: 'Menu', icon: UtensilsCrossed },
  { id: 'tables', label: 'Tables & QR', icon: QrCode },
  { id: 'sales', label: 'Sales', icon: BarChart3 },
  { id: 'reviews', label: 'Reviews', icon: Star },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

function AdminDashboardContent() {
  const { signOutUser } = useAuth();
  const { settings, settingsLoading } = useSettings();
  const { nowMs, applyServerTimestampSample } = useSyncedClock();
  const { navigate } = useRouter();
  const { showToast } = useToast();

  useWakeLock(true);

  const [tab, setTab] = useState<AdminTab>('live');
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [activeOrders, setActiveOrders] = useState<Order[]>([]);
  const [kitchenOrderStatusMap, setKitchenOrderStatusMap] = useState<Record<string, Order['status']>>({});
  const [calls, setCalls] = useState<WaiterCall[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [rewardCodesByOrder, setRewardCodesByOrder] = useState<Record<string, string>>({});
  const [todayPaidOrders, setTodayPaidOrders] = useState<Order[]>([]);
  const [statsRevision, setStatsRevision] = useState(0);

  const [soundUnlocked, setSoundUnlocked] = useState(() => isAudioAlertsUnlocked());
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [ordersSnapshotReady, setOrdersSnapshotReady] = useState(false);
  const [highlightedOrderIds, setHighlightedOrderIds] = useState<Set<string>>(() => new Set());

  // Waiter Call Popup & Deduplication states
  const [optimisticResolvedCallIds, setOptimisticResolvedCallIds] = useState<Set<string>>(
    () => new Set()
  );
  const [resolvingCallIds, setResolvingCallIds] = useState<Set<string>>(() => new Set());
  const [pulsingCallIds, setPulsingCallIds] = useState<Set<string>>(() => new Set());

  // Payment due UI states (source of truth is derived from Firestore activeOrders)
  const [collapsedTableIds, setCollapsedTableIds] = useState<Set<string>>(() => new Set());
  const [pulsingTableIds, setPulsingTableIds] = useState<Set<string>>(() => new Set());
  const [confirmTableId, setConfirmTableId] = useState<string | null>(null);
  const [unpaidListOpen, setUnpaidListOpen] = useState(false);
  const [optimisticPaidIds, setOptimisticPaidIds] = useState<Set<string>>(() => new Set());
  const [optimisticRestoredOrders, setOptimisticRestoredOrders] = useState<Order[]>([]);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoEntry, setUndoEntry] = useState<{
    undoKey: string;
    tableId: string;
    orderLabel?: string;
    payMethod: Exclude<PayMethod, ''>;
    signature?: string;
    dueSinceMs?: number;
    expiresAtMs: number;
    statsDateKey: string;
    statsDelta: DailyStatsDelta;
    orders: {
      id: string;
      prevStatus: Order['status'];
      prevPayMethod: PayMethod;
      prevBillRequested: boolean;
      hadKitchenOrder: boolean;
      snapshot: Order;
    }[];
  } | null>(null);
  const firstPaidSessionIdsRef = useRef<Map<string, string[]>>(new Map());

  const soundUnlockedRef = useRef(soundUnlocked);
  const soundEnabledRef = useRef(soundEnabled);
  soundUnlockedRef.current = soundUnlocked;
  soundEnabledRef.current = soundEnabled;

  const nowMsRef = useRef(nowMs);
  nowMsRef.current = nowMs;

  const knownOrderIdsRef = useRef<Set<string>>(new Set());
  const prevStatusesRef = useRef<Map<string, Order['status']>>(new Map());
  const initialOrdersLoadedRef = useRef(false);
  const clockSampledRef = useRef(false);

  const knownCallIdsRef = useRef<Set<string>>(new Set());
  const initialCallsLoadedRef = useRef(false);
  const resolvingCallLockRef = useRef<Set<string>>(new Set());

  const localDueMapRef = useRef<Map<string, { signature: string; dueSinceMs: number }>>(new Map());
  const prevDueSignaturesRef = useRef<Map<string, string>>(new Map());
  const dueInitializedRef = useRef(false);
  const lastAlertAtRef = useRef<Map<string, number>>(new Map());

  const cleanupTriggeredRef = useRef(false);
  const migrationTriggeredRef = useRef(false);
  const kitchenOrderIdsRef = useRef<Set<string>>(new Set());
  const undoLockRef = useRef(false);
  const highlightTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = highlightTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  // Background daily cleanup & non-destructive legacy migration: runs ONLY for owner
  useEffect(() => {
    if (!isFirebaseConfigured || !db || settingsLoading) return;
    if (!migrationTriggeredRef.current) {
      migrationTriggeredRef.current = true;
      void runSafeOwnerMigration().catch(() => {
        // Non-blocking: owner can retry or run migration steps anytime
      });
    }
    if (!cleanupTriggeredRef.current) {
      cleanupTriggeredRef.current = true;
      void runDailyCleanupIfNeeded(settings.retentionDays);
    }
  }, [settingsLoading, settings.retentionDays]);

  const handleUnlockSound = async () => {
    const ok = await unlockAudioAlerts();
    if (ok) {
      setSoundUnlocked(true);
      setSoundEnabled(true);
      showToast('Sound alerts enabled');
    } else {
      showToast('Could not enable sound alerts in this browser.');
    }
  };

  // Realtime Menu
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const unsub = onSnapshot(
      collection(db, 'menu'),
      (snap) => {
        const list: MenuItem[] = snap.docs.map((d) => {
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
        list.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
        setMenuItems(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'menu');
        } catch {
          // Handled
        }
      }
    );
    return () => unsub();
  }, []);

  // Realtime Active Orders (status != paid)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const q = query(collection(db, 'orders'), where('status', '!=', 'paid'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const dedupedMap = new Map<string, Order>();
        snap.docs.forEach((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          if (data.status === 'paid') return;
          dedupedMap.set(d.id, {
            id: d.id,
            tableId: String(data.tableId || ''),
            uid: String(data.uid || ''),
            sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
            items: Array.isArray(data.items) ? data.items : [],
            note: String(data.note || ''),
            status: (data.status as Order['status']) || 'new',
            payMethod: (data.payMethod as PayMethod) || '',
            billRequested: Boolean(data.billRequested),
            couponCode: String(data.couponCode || ''),
            createdAt: data.createdAt ?? null,
            paidAt: data.paidAt ?? null,
          });
        });

        const snapNow = nowMsRef.current;
        const list = dedupeAndSortLiveOrdersNewestFirst(
          Array.from(dedupedMap.values()),
          snapNow
        );

        list.forEach((order) => {
          const prevStatus = prevStatusesRef.current.get(order.id);
          if (
            prevStatus &&
            prevStatus !== order.status &&
            (order.status === 'ready' || order.status === 'served' || order.status === 'paid')
          ) {
            recordOrderDoneTime(order.id, snapNow);
          }
        });

        if (initialOrdersLoadedRef.current) {
          const brandNew = list.filter(
            (o) => !knownOrderIdsRef.current.has(o.id) && o.status === 'new'
          );
          if (brandNew.length > 0) {
            const latest = brandNew[0];
            const latestCreated = toDate(latest.createdAt)?.getTime();
            if (!clockSampledRef.current && latestCreated) {
              clockSampledRef.current = true;
              applyServerTimestampSample(latestCreated);
            }
            showToast(`New order — Table ${latest.tableId}`);
            if (soundEnabledRef.current && soundUnlockedRef.current) {
              playNotificationSound('new-order');
            }

            const newIds = brandNew.map((o) => o.id);
            setHighlightedOrderIds((prev) => {
              const next = new Set(prev);
              newIds.forEach((id) => next.add(id));
              return next;
            });

            newIds.forEach((id) => {
              const prevTimer = highlightTimersRef.current.get(id);
              if (prevTimer) clearTimeout(prevTimer);
              const timer = setTimeout(() => {
                highlightTimersRef.current.delete(id);
                setHighlightedOrderIds((prev) => {
                  if (!prev.has(id)) return prev;
                  const next = new Set(prev);
                  next.delete(id);
                  return next;
                });
              }, 8000);
              highlightTimersRef.current.set(id, timer);
            });
          }
        } else {
          initialOrdersLoadedRef.current = true;
        }

        const nextStatusMap = new Map<string, Order['status']>();
        list.forEach((o) => nextStatusMap.set(o.id, o.status));
        prevStatusesRef.current = nextStatusMap;
        knownOrderIdsRef.current = new Set(list.map((o) => o.id));

        setActiveOrders(list);
        setOrdersSnapshotReady(true);

        const activeIdSet = new Set(list.map((o) => o.id));
        setOptimisticPaidIds((prev) => {
          if (prev.size === 0) return prev;
          let changed = false;
          const next = new Set<string>();
          prev.forEach((id) => {
            if (activeIdSet.has(id)) next.add(id);
            else changed = true;
          });
          return changed ? next : prev;
        });
        setOptimisticRestoredOrders((prev) => {
          if (prev.length === 0) return prev;
          const filtered = prev.filter((o) => !activeIdSet.has(o.id));
          return filtered.length === prev.length ? prev : filtered;
        });
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'orders');
        } catch {
          // Handled
        }
      }
    );
    return () => unsub();
  }, [applyServerTimestampSample, showToast]);

  // Realtime Unresolved Waiter Calls (with call-ID deduplication & instant audio alert)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const q = query(collection(db, 'calls'), where('done', '==', false));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const dedupedMap = new Map<string, WaiterCall>();
        snap.docs.forEach((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          if (data.done === true) return;
          dedupedMap.set(d.id, {
            id: d.id,
            tableId: String(data.tableId || ''),
            uid: String(data.uid || ''),
            done: Boolean(data.done),
            createdAt: data.createdAt ?? null,
          });
        });

        const list = Array.from(dedupedMap.values()).sort((a, b) => {
          const ta = toDate(a.createdAt)?.getTime() ?? 0;
          const tb = toDate(b.createdAt)?.getTime() ?? 0;
          if (ta !== tb) return ta - tb;
          return a.id.localeCompare(b.id);
        });

        if (initialCallsLoadedRef.current) {
          const brandNewCalls = list.filter((c) => !knownCallIdsRef.current.has(c.id));
          list.forEach((c) => knownCallIdsRef.current.add(c.id));

          if (brandNewCalls.length > 0) {
            const newIds = brandNewCalls.map((c) => c.id);
            showToast(
              brandNewCalls.length === 1
                ? `Waiter called — Table ${brandNewCalls[0].tableId}`
                : `${brandNewCalls.length} new waiter calls`
            );
            if (soundEnabledRef.current && soundUnlockedRef.current) {
              playNotificationSound('waiter-call');
            }
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate([140, 60, 140]);
            }
            setPulsingCallIds((prev) => {
              const next = new Set(prev);
              newIds.forEach((id) => next.add(id));
              return next;
            });
            setTimeout(() => {
              setPulsingCallIds((prev) => {
                const next = new Set(prev);
                newIds.forEach((id) => next.delete(id));
                return next;
              });
            }, 2600);
          }
        } else {
          list.forEach((c) => knownCallIdsRef.current.add(c.id));
          initialCallsLoadedRef.current = true;
        }

        const activeCallIds = new Set(list.map((c) => c.id));
        setOptimisticResolvedCallIds((prev) => {
          if (prev.size === 0) return prev;
          let changed = false;
          const next = new Set<string>();
          prev.forEach((id) => {
            if (activeCallIds.has(id)) next.add(id);
            else changed = true;
          });
          return changed ? next : prev;
        });

        setCalls(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'calls');
        } catch {
          // Handled
        }
      }
    );
    return () => unsub();
  }, [showToast]);

  // Realtime Kitchen Order Projections (status != paid) for seamless sync
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const q = query(collection(db, 'kitchenOrders'), where('status', '!=', 'paid'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const nextMap: Record<string, Order['status']> = {};
        const nextIds = new Set<string>();
        snap.docs.forEach((d) => {
          nextIds.add(d.id);
          const status = d.data().status as Order['status'] | undefined;
          if (status) {
            nextMap[d.id] = status;
          }
        });
        kitchenOrderIdsRef.current = nextIds;
        setKitchenOrderStatusMap(nextMap);
      },
      () => {
        // Non-blocking if rules not deployed yet
      }
    );
    return () => unsub();
  }, []);

  // Realtime Private Review Rewards (owner-only couponCode join)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const unsub = onSnapshot(
      collection(db, 'reviewRewards'),
      (snap) => {
        const nextMap: Record<string, string> = {};
        snap.docs.forEach((d) => {
          const code = d.data().couponCode;
          if (typeof code === 'string' && code) {
            nextMap[d.id] = code;
          }
        });
        setRewardCodesByOrder(nextMap);
      },
      () => {
        // Non-blocking if rules not deployed yet
      }
    );
    return () => unsub();
  }, []);

  // Realtime Reviews (owner sees all reviews including hidden)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const unsub = onSnapshot(
      collection(db, 'reviews'),
      (snap) => {
        const list: Review[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            orderId: String(data.orderId || d.id),
            uid: typeof data.uid === 'string' ? data.uid : undefined,
            tableId: String(data.tableId || ''),
            rating: Number(data.rating || 5),
            tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
            comment: String(data.comment || ''),
            couponCode: typeof data.couponCode === 'string' ? data.couponCode : undefined,
            hidden: Boolean(data.hidden),
            createdAt: data.createdAt ?? null,
          };
        });
        list.sort(
          (a, b) =>
            (toDate(b.createdAt)?.getTime() ?? 0) -
            (toDate(a.createdAt)?.getTime() ?? 0)
        );
        setReviews(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'reviews');
        } catch {
          // Handled
        }
      }
    );
    return () => unsub();
  }, []);

  const todayDateKey = toLocalDateKey(new Date(nowMs));

  // Fetch ONLY today's paid orders (single-field query on paidAt >= startOfToday)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    let cancelled = false;
    void (async () => {
      try {
        const startOfToday = new Date(nowMsRef.current);
        startOfToday.setHours(0, 0, 0, 0);
        const q = query(
          collection(db, 'orders'),
          where('paidAt', '>=', Timestamp.fromDate(startOfToday)),
          orderBy('paidAt', 'desc')
        );
        const snap = await getDocs(q);
        if (cancelled) return;
        const paidToday = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: d.id,
              tableId: String(data.tableId || ''),
              uid: String(data.uid || ''),
              sessionId: typeof data.sessionId === 'string' ? data.sessionId : undefined,
              items: Array.isArray(data.items) ? data.items : [],
              note: String(data.note || ''),
              status: (data.status as Order['status']) || 'new',
              payMethod: (data.payMethod as PayMethod) || '',
              billRequested: Boolean(data.billRequested),
              couponCode: String(data.couponCode || ''),
              createdAt: data.createdAt ?? null,
              paidAt: data.paidAt ?? null,
            } as Order;
          })
          .filter((o) => o.status === 'paid');
        setTodayPaidOrders(paidToday);
      } catch {
        // Non-blocking
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [todayDateKey, statsRevision, activeOrders.length]);

  const menuMap = useMemo(() => {
    const map = new Map<string, MenuItem>();
    menuItems.forEach((m) => map.set(m.id, m));
    return map;
  }, [menuItems]);

  const todayPaidSales = useMemo(
    () =>
      todayPaidOrders.reduce(
        (sum, o) => sum + computeOrderTotal(o.items, menuMap).total,
        0
      ),
    [todayPaidOrders, menuMap]
  );

  const avgRating = useMemo(() => {
    if (reviews.length === 0) return 0;
    const sum = reviews.reduce((s, r) => s + r.rating, 0);
    return Math.round((sum / reviews.length) * 10) / 10;
  }, [reviews]);

  const visibleActiveOrders = useMemo(() => {
    const rank: Record<Order['status'], number> = {
      new: 0,
      preparing: 1,
      ready: 2,
      served: 3,
      paid: 4,
    };
    const merged = activeOrders.map((order) => {
      if (order.status === 'paid') return order;
      const kStatus = kitchenOrderStatusMap[order.id];
      if (kStatus && rank[kStatus] > rank[order.status]) {
        return { ...order, status: kStatus };
      }
      return order;
    });
    const base = merged.filter((o) => !optimisticPaidIds.has(o.id));
    if (optimisticRestoredOrders.length === 0) {
      return dedupeAndSortLiveOrdersNewestFirst(base, nowMsRef.current);
    }
    const baseIds = new Set(base.map((o) => o.id));
    const extra = optimisticRestoredOrders.filter(
      (o) => !baseIds.has(o.id) && !optimisticPaidIds.has(o.id)
    );
    const combined = extra.length > 0 ? [...base, ...extra] : base;
    return dedupeAndSortLiveOrdersNewestFirst(combined, nowMsRef.current);
  }, [activeOrders, kitchenOrderStatusMap, optimisticPaidIds, optimisticRestoredOrders]);

  const kitchenOrderIds = useMemo(
    () => new Set(Object.keys(kitchenOrderStatusMap)),
    [kitchenOrderStatusMap]
  );

  // Record done timestamps when kitchen updates kitchenOrders to ready/served
  useEffect(() => {
    const snapNow = nowMsRef.current;
    visibleActiveOrders.forEach((order) => {
      if (order.status === 'ready' || order.status === 'served') {
        recordOrderDoneTime(order.id, snapNow);
      }
    });
  }, [visibleActiveOrders]);

  const ownerReviews = useMemo(
    () =>
      reviews.map((rev) => ({
        ...rev,
        couponCode: rewardCodesByOrder[rev.orderId] || rewardCodesByOrder[rev.id] || rev.couponCode || '',
      })),
    [reviews, rewardCodesByOrder]
  );

  const visibleCalls = useMemo(
    () => calls.filter((c) => !c.done && !optimisticResolvedCallIds.has(c.id)),
    [calls, optimisticResolvedCallIds]
  );

  const tableGroups = useMemo(
    () => groupActiveOrdersByTable(visibleActiveOrders, menuMap),
    [visibleActiveOrders, menuMap]
  );

  const tableGroupsMap = useMemo(
    () => new Map(tableGroups.map((g) => [g.tableId, g])),
    [tableGroups]
  );

  const paymentDueTables = useMemo(
    () => derivePaymentDueTables(visibleActiveOrders, menuMap, nowMs, localDueMapRef.current),
    [visibleActiveOrders, menuMap, nowMs]
  );

  const paymentDueMap = useMemo(
    () => new Map(paymentDueTables.map((t) => [t.tableId, t])),
    [paymentDueTables]
  );

  const unpaidServedOrders = useMemo(
    () => visibleActiveOrders.filter((o) => o.status === 'served'),
    [visibleActiveOrders]
  );

  // Trigger distinct sound + vibration + popup expansion on Payment due entry and every 5 minutes
  useEffect(() => {
    if (!ordersSnapshotReady) return;

    if (!dueInitializedRef.current) {
      const initMap = new Map<string, string>();
      paymentDueTables.forEach((t) => {
        initMap.set(t.tableId, t.signature);
        lastAlertAtRef.current.set(t.tableId, t.dueSinceMs);
      });
      prevDueSignaturesRef.current = initMap;
      dueInitializedRef.current = true;
      return;
    }

    const activeIds = new Set(paymentDueTables.map((t) => t.tableId));

    // Clean stale alert timestamps and collapsed UI entries for tables no longer Payment due
    Array.from(lastAlertAtRef.current.keys()).forEach((tid) => {
      if (!activeIds.has(tid)) {
        lastAlertAtRef.current.delete(tid);
      }
    });
    setCollapsedTableIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((tid) => {
        if (activeIds.has(tid)) next.add(tid);
        else changed = true;
      });
      return changed ? next : prev;
    });

    const tablesToReopen: string[] = [];
    const tablesToPulse: string[] = [];
    const nextSigMap = new Map<string, string>();

    paymentDueTables.forEach((t) => {
      nextSigMap.set(t.tableId, t.signature);
      const prevSig = prevDueSignaturesRef.current.get(t.tableId);
      const lastAlert = lastAlertAtRef.current.get(t.tableId) ?? t.dueSinceMs;

      if (prevSig === undefined || prevSig !== t.signature) {
        lastAlertAtRef.current.set(t.tableId, nowMs);
        tablesToReopen.push(t.tableId);
        tablesToPulse.push(t.tableId);
      } else if (nowMs - lastAlert >= PAYMENT_DUE_REALERT_INTERVAL_MS) {
        lastAlertAtRef.current.set(t.tableId, nowMs);
        tablesToReopen.push(t.tableId);
        tablesToPulse.push(t.tableId);
      }
    });

    prevDueSignaturesRef.current = nextSigMap;

    if (tablesToReopen.length > 0) {
      setCollapsedTableIds((prev) => {
        const next = new Set(prev);
        tablesToReopen.forEach((id) => next.delete(id));
        return next;
      });

      if (soundEnabledRef.current && soundUnlockedRef.current) {
        playNotificationSound('payment-due');
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([150, 70, 150]);
      }

      setPulsingTableIds((prev) => {
        const next = new Set(prev);
        tablesToPulse.forEach((id) => next.add(id));
        return next;
      });
      setTimeout(() => {
        setPulsingTableIds((prev) => {
          const next = new Set(prev);
          tablesToPulse.forEach((id) => next.delete(id));
          return next;
        });
      }, 2600);
    }
  }, [paymentDueTables, ordersSnapshotReady, nowMs]);

  // Auto-expire 10-second Undo snackbar
  useEffect(() => {
    if (!undoEntry) return;
    if (nowMs >= undoEntry.expiresAtMs) {
      setUndoEntry(null);
    }
  }, [undoEntry, nowMs]);

  const expandedDueTables = useMemo(
    () => paymentDueTables.filter((t) => !collapsedTableIds.has(t.tableId)),
    [paymentDueTables, collapsedTableIds]
  );

  const confirmTable = confirmTableId ? paymentDueMap.get(confirmTableId) || null : null;

  const handleResolveWaiterCall = (call: WaiterCall) => {
    if (!db || resolvingCallLockRef.current.has(call.id)) return;
    resolvingCallLockRef.current.add(call.id);
    setResolvingCallIds((prev) => new Set(prev).add(call.id));
    setOptimisticResolvedCallIds((prev) => new Set(prev).add(call.id));
    showToast(`Table ${call.tableId} waiter call resolved.`);

    void updateDoc(doc(db, 'calls', call.id), { done: true })
      .catch((err) => {
        setOptimisticResolvedCallIds((prev) => {
          const next = new Set(prev);
          next.delete(call.id);
          return next;
        });
        showToast('Could not resolve waiter call.');
        try {
          handleFirestoreError(err, OperationType.UPDATE, `calls/${call.id}`);
        } catch {
          // Logged
        }
      })
      .finally(() => {
        resolvingCallLockRef.current.delete(call.id);
        setResolvingCallIds((prev) => {
          const next = new Set(prev);
          next.delete(call.id);
          return next;
        });
      });
  };

  const handleMarkOrdersPaid = (
    ordersToPay: Order[],
    tableId: string,
    payMethod: Exclude<PayMethod, ''>,
    options?: {
      resolveTableCalls?: boolean;
      dueSignature?: string;
      dueSinceMs?: number;
      orderLabel?: string;
    }
  ) => {
    if (!db) return;
    const seen = new Set<string>();
    const validOrders = ordersToPay.filter((o) => {
      if (!o?.id || o.status === 'paid' || seen.has(o.id) || optimisticPaidIds.has(o.id)) {
        return false;
      }
      seen.add(o.id);
      return true;
    });
    if (validOrders.length === 0) return;

    const paidIds = validOrders.map((o) => o.id);
    const paidIdSet = new Set(paidIds);
    const nowSnap = nowMsRef.current;
    const statsDateKey = toLocalDateKey(new Date(nowSnap));
    const statsDelta = computeDailyStatsDelta(
      validOrders.map((o) => ({ order: o, payMethod })),
      menuMap
    );

    const orderMeta = validOrders.map((o) => ({
      id: o.id,
      prevStatus: o.status,
      prevPayMethod: o.payMethod,
      prevBillRequested: o.billRequested,
      hadKitchenOrder: kitchenOrderIdsRef.current.has(o.id),
      snapshot: o,
    }));

    const undoKey = `${nowSnap}_${tableId}_${paidIds[0]}`;
    const paidSessionIds = Array.from(
      new Set(
        validOrders
          .map((o) => o.sessionId)
          .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0)
      )
    );

    setOptimisticPaidIds((prev) => {
      const next = new Set(prev);
      paidIds.forEach((id) => next.add(id));
      return next;
    });
    setOptimisticRestoredOrders((prev) => prev.filter((o) => !paidIdSet.has(o.id)));
    setTodayPaidOrders((prev) => {
      const existing = new Set(prev.map((o) => o.id));
      const additions = validOrders
        .filter((o) => !existing.has(o.id))
        .map((o) => ({ ...o, status: 'paid' as const, payMethod }));
      return additions.length > 0 ? [...additions, ...prev] : prev;
    });
    setConfirmTableId((cur) => (cur === tableId ? null : cur));
    setUndoEntry({
      undoKey,
      tableId,
      orderLabel: options?.orderLabel,
      payMethod,
      signature: options?.dueSignature,
      dueSinceMs: options?.dueSinceMs,
      expiresAtMs: nowSnap + 10000,
      statsDateKey,
      statsDelta,
      orders: orderMeta,
    });

    const batch = writeBatch(db);
    validOrders.forEach((o) => {
      recordOrderDoneTime(o.id, nowSnap);
      batch.update(doc(db, 'orders', o.id), {
        status: 'paid',
        payMethod,
        paidAt: serverTimestamp(),
      });
      if (kitchenOrderIdsRef.current.has(o.id)) {
        batch.update(doc(db, 'kitchenOrders', o.id), {
          status: 'paid',
        });
      }
    });

    applyDailyStatsIncrement(batch, statsDateKey, statsDelta, 1);

    if (options?.resolveTableCalls) {
      visibleCalls
        .filter((c) => c.tableId === tableId && !c.done)
        .forEach((c) => {
          batch.update(doc(db, 'calls', c.id), { done: true });
        });
    }

    void batch
      .commit()
      .then(() => {
        setStatsRevision((n) => n + 1);
        void logOwnerAction(
          'payment_received',
          `table_${tableId}`,
          `Marked ${paidIds.length} order(s) paid (${payMethod}) for Table ${tableId}`
        );
        if (paidSessionIds.length > 0) {
          void recordPaymentActivityOnTableSessions(paidSessionIds, nowMsRef.current).then(
            ({ firstPaidSessionIds }) => {
              if (firstPaidSessionIds.length > 0) {
                firstPaidSessionIdsRef.current.set(undoKey, firstPaidSessionIds);
              }
            }
          );
        }
      })
      .catch((err) => {
        firstPaidSessionIdsRef.current.delete(undoKey);
        setOptimisticPaidIds((prev) => {
          const next = new Set(prev);
          paidIds.forEach((id) => next.delete(id));
          return next;
        });
        setTodayPaidOrders((prev) => prev.filter((o) => !paidIdSet.has(o.id)));
        setUndoEntry((cur) => (cur?.tableId === tableId ? null : cur));
        showToast('Could not mark payment received.');
        try {
          handleFirestoreError(err, OperationType.WRITE, 'orders');
        } catch {
          // Logged
        }
      });
  };

  const handleConfirmPaymentReceived = (
    table: PaymentDueTable,
    payMethod: Exclude<PayMethod, ''>
  ) => {
    handleMarkOrdersPaid(table.orders, table.tableId, payMethod, {
      resolveTableCalls: true,
      dueSignature: table.signature,
      dueSinceMs: table.dueSinceMs,
    });
  };

  const handleUndoPayment = () => {
    if (!db || !undoEntry || undoLockRef.current) return;
    undoLockRef.current = true;
    setUndoBusy(true);
    const entry = undoEntry;
    const undoIds = entry.orders.map((o) => o.id);
    const undoIdSet = new Set(undoIds);

    if (entry.signature && typeof entry.dueSinceMs === 'number') {
      seedPaymentDueSince(entry.tableId, entry.signature, entry.dueSinceMs);
    }
    setOptimisticPaidIds((prev) => {
      const next = new Set(prev);
      undoIds.forEach((id) => next.delete(id));
      return next;
    });
    setOptimisticRestoredOrders((prev) => {
      const existing = new Set(prev.map((o) => o.id));
      const toRestore = entry.orders
        .map((o) => o.snapshot)
        .filter((o) => !existing.has(o.id));
      return toRestore.length > 0 ? [...prev, ...toRestore] : prev;
    });
    setTodayPaidOrders((prev) => prev.filter((o) => !undoIdSet.has(o.id)));
    setUndoEntry(null);
    showToast(`Payment undone — Table ${entry.tableId} restored.`);

    const batch = writeBatch(db);
    entry.orders.forEach((o) => {
      const restoredStatus = o.prevStatus === 'paid' ? 'served' : o.prevStatus;
      batch.update(doc(db, 'orders', o.id), {
        status: restoredStatus,
        payMethod: o.prevPayMethod,
        billRequested: o.prevBillRequested,
        paidAt: null,
      });
      if (o.hadKitchenOrder) {
        batch.update(doc(db, 'kitchenOrders', o.id), {
          status: restoredStatus,
        });
      } else {
        batch.set(doc(db, 'kitchenOrders', o.id), {
          orderId: o.id,
          tableId: o.snapshot.tableId,
          items: o.snapshot.items,
          note: o.snapshot.note,
          status: restoredStatus,
          createdAt: o.snapshot.createdAt ?? serverTimestamp(),
        });
      }
    });

    applyDailyStatsIncrement(batch, entry.statsDateKey, entry.statsDelta, -1);

    void batch
      .commit()
      .then(() => {
        setStatsRevision((n) => n + 1);
        const firstPaidSids = firstPaidSessionIdsRef.current.get(entry.undoKey) || [];
        firstPaidSessionIdsRef.current.delete(entry.undoKey);
        if (firstPaidSids.length > 0) {
          void revertPaymentActivityOnTableSessions(firstPaidSids);
        }
        void logOwnerAction(
          'payment_undone',
          `table_${entry.tableId}`,
          `Undid payment for ${undoIds.length} order(s) on Table ${entry.tableId}`
        );
      })
      .catch((err) => {
        setOptimisticRestoredOrders((prev) => prev.filter((o) => !undoIdSet.has(o.id)));
        showToast('Could not undo payment.');
        try {
          handleFirestoreError(err, OperationType.WRITE, 'orders');
        } catch {
          // Logged
        }
      })
      .finally(() => {
        undoLockRef.current = false;
        setUndoBusy(false);
      });
  };

  const totalDueAmount = useMemo(
    () => paymentDueTables.reduce((sum, t) => sum + t.total, 0),
    [paymentDueTables]
  );
  const anyOverdue = paymentDueTables.some((t) => t.isOverdue);
  const undoSecondsLeft = undoEntry
    ? Math.max(1, Math.ceil((undoEntry.expiresAtMs - nowMs) / 1000))
    : 0;

  return (
    <div className="min-h-screen bg-white dark:bg-black text-black dark:text-white flex flex-col md:flex-row">
      {/* Desktop / Tablet Sidebar */}
      <aside className="hidden md:flex md:w-64 md:shrink-0 md:flex-col md:sticky md:top-0 md:h-screen border-r border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black p-5 justify-between no-print">
        <div className="space-y-8">
          <div className="flex items-center gap-3 px-1">
            <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="md" />
            <div className="min-w-0">
              <p className="text-sm font-bold tracking-tight truncate">{settings.name}</p>
              <p className="text-[11px] font-normal text-neutral-500">Owner studio</p>
            </div>
          </div>

          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              const badgeCount = item.id === 'live' ? paymentDueTables.length : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`relative spring-transition active:scale-[0.98] w-full min-h-[44px] px-3.5 rounded-[14px] flex items-center justify-between gap-2 text-sm ${
                    active
                      ? 'font-bold text-white dark:text-black'
                      : 'font-medium text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-900 hover:text-black dark:hover:text-white'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="admin-nav-active"
                      transition={APPLE_SPRING}
                      className="absolute inset-0 rounded-[14px] bg-black dark:bg-white"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-3 min-w-0">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {badgeCount > 0 && (
                    <span
                      key={badgeCount}
                      aria-label={`${badgeCount} tables with payment due`}
                      className={`badge-pop relative z-10 min-w-[22px] h-[22px] px-1.5 rounded-full text-[11px] font-bold tabular-nums inline-flex items-center justify-center shrink-0 ${
                        active
                          ? 'bg-white text-black dark:bg-black dark:text-white'
                          : 'bg-black text-white dark:bg-white dark:text-black'
                      }`}
                    >
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 pt-4 border-t border-neutral-100 dark:border-neutral-900">
          <div className="flex items-center justify-between gap-2">
            <PWAInstallButton compact />
            <ThemeToggle />
          </div>
          <button
            type="button"
            onClick={() => navigate(`${STAFF_BASE_PATH}/kitchen`)}
            className="w-full min-h-[42px] px-3.5 rounded-[14px] border border-neutral-200 dark:border-neutral-800 text-xs font-medium flex items-center gap-2.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
          >
            <ChefHat className="h-4 w-4" />
            <span>Kitchen screen</span>
          </button>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="w-full min-h-[42px] px-3.5 rounded-[14px] text-xs font-medium text-neutral-500 hover:text-black dark:hover:text-white flex items-center gap-2.5"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <OfflineBanner />

        {/* Mobile Top Bar */}
        <header className="md:hidden sticky top-0 z-30 backdrop-blur-xl bg-white/85 dark:bg-black/85 border-b border-neutral-200 dark:border-neutral-800 px-3 sm:px-4 py-3 flex items-center justify-between gap-2 pt-safe no-print">
          <div className="flex items-center gap-2 min-w-0">
            <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="sm" />
            <span className="text-sm font-bold tracking-tight truncate">
              {settings.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <PWAInstallButton compact />
            <ThemeToggle compact />
            <button
              type="button"
              onClick={() => navigate(`${STAFF_BASE_PATH}/kitchen`)}
              aria-label="Kitchen screen"
              className="h-10 w-10 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center"
            >
              <ChefHat className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              aria-label="Sign out"
              className="h-10 w-10 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Persistent Waiter Calls Strip across EVERY owner tab */}
        <AnimatePresence initial={false}>
          {visibleCalls.length > 0 && (
            <motion.div
              key="admin-waiter-calls-strip"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: APPLE_EASE }}
              className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-100 dark:bg-neutral-900 text-black dark:text-white no-print"
            >
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                  <span className="inline-flex items-center gap-1.5 font-bold tracking-tight">
                    <span className="h-2 w-2 rounded-full live-dot shrink-0" />
                    <Bell className="h-3.5 w-3.5 shrink-0" />
                    <span className="tabular-nums">
                      Waiter calls ({visibleCalls.length} pending)
                    </span>
                  </span>
                  <span className="font-bold text-black dark:text-white truncate">
                    {Array.from(new Set(visibleCalls.map((c) => `Table ${c.tableId}`))).join(', ')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleResolveWaiterCall(visibleCalls[0])}
                  className="spring-transition active:scale-95 min-h-[30px] px-3 rounded-full bg-black text-white dark:bg-white dark:text-black text-[11px] font-bold shrink-0"
                >
                  Attend Table {visibleCalls[0].tableId}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Persistent Payments Due Strip at top of EVERY owner tab */}
        <AnimatePresence initial={false}>
          {paymentDueTables.length > 0 && (
            <motion.div
              key="admin-payments-due-strip"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: APPLE_EASE }}
              className="border-b border-black dark:border-white bg-black text-white dark:bg-white dark:text-black no-print"
            >
              <button
                type="button"
                onClick={() => setCollapsedTableIds(new Set())}
                className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:opacity-90 transition-opacity"
              >
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold tracking-tight">
                    <Receipt className="h-3.5 w-3.5 shrink-0" />
                    <span className="tabular-nums">
                      Payments due ({paymentDueTables.length})
                    </span>
                  </span>
                  <span className="text-xs font-bold truncate">
                    {paymentDueTables.map((t) => `Table ${t.tableId}`).join(', ')}
                  </span>
                  {anyOverdue && (
                    <span className="px-2 py-0.5 rounded-full bg-white text-black dark:bg-black dark:text-white text-[10px] font-bold">
                      Overdue
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs tabular-nums">
                  <span className="font-bold">{formatINR(totalDueAmount)}</span>
                  <span className="font-normal underline underline-offset-4 opacity-85">Open</span>
                </div>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-10">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={tab}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: APPLE_EASE }}
            >
              {tab === 'live' && (
                <AdminLiveTab
                  settings={settings}
                  activeOrders={visibleActiveOrders}
                  tableGroups={tableGroups}
                  newlyArrivedOrderIds={highlightedOrderIds}
                  kitchenOrderIds={kitchenOrderIds}
                  todayPaidSales={todayPaidSales}
                  calls={visibleCalls}
                  menuMap={menuMap}
                  avgRating={avgRating}
                  reviewCount={reviews.length}
                  nowMs={nowMs}
                  soundUnlocked={soundUnlocked}
                  soundEnabled={soundEnabled}
                  onUnlockSound={() => void handleUnlockSound()}
                  onToggleSound={() => setSoundEnabled((v) => !v)}
                  paymentDueMap={paymentDueMap}
                  unpaidServedCount={unpaidServedOrders.length}
                  onOpenUnpaidList={() => setUnpaidListOpen(true)}
                  onConfirmPaymentReceived={handleConfirmPaymentReceived}
                  onPayOrders={handleMarkOrdersPaid}
                  onResolveCall={handleResolveWaiterCall}
                />
              )}
              {tab === 'history' && (
                <AdminHistoryTab
                  menuMap={menuMap}
                  retentionDays={normalizeRetentionDays(settings.retentionDays)}
                />
              )}
              {tab === 'menu' && <AdminMenuTab menuItems={menuItems} />}
              {tab === 'tables' && <AdminTablesQRTab settings={settings} />}
              {tab === 'sales' && (
                <AdminSalesTab
                  menuMap={menuMap}
                  settings={settings}
                  activeOrders={visibleActiveOrders}
                  todayPaidOrders={todayPaidOrders}
                  statsRevision={statsRevision}
                  paymentDueMap={paymentDueMap}
                  onOpenPaymentConfirm={(t) => setConfirmTableId(t.tableId)}
                />
              )}
              {tab === 'reviews' && <AdminReviewsTab reviews={ownerReviews} />}
              {tab === 'settings' && (
                <AdminSettingsTab
                  settings={settings}
                  onResetComplete={() => {
                    setOptimisticPaidIds(new Set());
                    setOptimisticRestoredOrders([]);
                    setOptimisticResolvedCallIds(new Set());
                    setCollapsedTableIds(new Set());
                    setPulsingTableIds(new Set());
                    setPulsingCallIds(new Set());
                    setUndoEntry(null);
                    setTodayPaidOrders([]);
                    localDueMapRef.current.clear();
                    prevDueSignaturesRef.current.clear();
                    lastAlertAtRef.current.clear();
                    dueInitializedRef.current = false;
                    knownOrderIdsRef.current.clear();
                    prevStatusesRef.current.clear();
                    knownCallIdsRef.current.clear();
                    resolvingCallLockRef.current.clear();
                    highlightTimersRef.current.forEach((timer) => clearTimeout(timer));
                    highlightTimersRef.current.clear();
                    setHighlightedOrderIds(new Set());
                    setStatsRevision((n) => n + 1);
                  }}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Admin sections"
        className="md:hidden fixed inset-x-0 bottom-0 z-30 backdrop-blur-xl bg-white/90 dark:bg-black/90 border-t border-neutral-200 dark:border-neutral-800 pb-safe no-print"
      >
        <div className="flex items-center overflow-x-auto no-scrollbar px-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            const badgeCount = item.id === 'live' ? paymentDueTables.length : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative spring-transition active:scale-95 flex-1 min-w-[60px] py-2 flex flex-col items-center justify-center gap-0.5 text-[10px] ${
                  active ? 'font-bold text-black dark:text-white' : 'font-normal text-neutral-400 dark:text-neutral-600'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="admin-mobile-indicator"
                    transition={APPLE_SPRING}
                    className="absolute top-0 h-0.5 w-6 rounded-full bg-black dark:bg-white"
                  />
                )}
                <div className="relative">
                  <Icon className="h-4 w-4" />
                  {badgeCount > 0 && (
                    <span className="badge-pop absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-black text-white dark:bg-white dark:text-black text-[9px] font-bold tabular-nums flex items-center justify-center">
                      {badgeCount}
                    </span>
                  )}
                </div>
                <span className="truncate max-w-[58px]">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Owner-only Instant Waiter Call Popups (across all tabs, persistent across refresh) */}
      <WaiterCallPopupStack
        calls={visibleCalls}
        tableGroupsMap={tableGroupsMap}
        pulsingCallIds={pulsingCallIds}
        resolvingCallIds={resolvingCallIds}
        nowMs={nowMs}
        soundUnlocked={soundUnlocked}
        hasUndoSnackbar={Boolean(undoEntry)}
        onUnlockSound={() => void handleUnlockSound()}
        onResolveCall={handleResolveWaiterCall}
      />

      {/* Owner-only Payment Due Popups, Confirm Modal, Safety Net List & 10s Undo */}
      <PaymentDueAlertStack
        tables={expandedDueTables}
        pulsingTableIds={pulsingTableIds}
        soundUnlocked={soundUnlocked}
        onUnlockSound={() => void handleUnlockSound()}
        onLater={(tid) =>
          setCollapsedTableIds((prev) => {
            const next = new Set(prev);
            next.add(tid);
            return next;
          })
        }
        onPaymentReceived={handleConfirmPaymentReceived}
      />

      <PaymentConfirmModal
        table={confirmTable}
        onClose={() => setConfirmTableId(null)}
        onConfirm={handleConfirmPaymentReceived}
      />

      <UnpaidServedListModal
        open={unpaidListOpen}
        servedOrders={unpaidServedOrders}
        paymentDueMap={paymentDueMap}
        menuMap={menuMap}
        onClose={() => setUnpaidListOpen(false)}
        onPaymentReceived={(t) => setConfirmTableId(t.tableId)}
      />

      <AnimatePresence>
        {undoEntry && (
          <PaymentUndoSnackbar
            key="admin-undo-snackbar"
            tableId={undoEntry.tableId}
            orderLabel={undoEntry.orderLabel}
            payMethod={undoEntry.payMethod}
            secondsLeft={undoSecondsLeft}
            undoBusy={undoBusy}
            onUndo={handleUndoPayment}
            onDismiss={() => setUndoEntry(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export default function AdminPage() {
  return (
    <StaffAccessGate allowedRoles={['owner']}>
      <AdminDashboardContent />
    </StaffAccessGate>
  );
}
