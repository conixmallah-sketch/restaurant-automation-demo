import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Bell,
  LayoutGrid,
  LogOut,
  Search,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useSyncedClock } from '../context/ClockContext';
import { useSettings } from '../context/SettingsContext';
import { useWakeLock } from '../hooks/useWakeLock';
import { STAFF_BASE_PATH, useRouter } from '../lib/router';
import {
  clampOrderQuantity,
  computeOrderCountdown,
  formatTimeShort,
  getMenuPhotoSrc,
  inspectOrderItems,
  isAudioAlertsUnlocked,
  playNotificationSound,
  recordOrderDoneTime,
  toDate,
  unlockAudioAlerts,
} from '../lib/utils';
import type { OrderItem, OrderStatus, WaiterCall } from '../types';
import type { Timestamp } from 'firebase/firestore';
import {
  BrandLogo,
  OfflineBanner,
  PWAInstallButton,
  ThemeToggle,
  VegMark,
  useToast,
} from '../components/ui/Common';
import { APPLE_EASE, APPLE_SPRING } from '../components/ui/MotionPrimitives';
import { DishFallbackArt } from '../components/customer/MenuCard';
import { StaffAccessGate } from '../components/staff/StaffAccessGate';

type KitchenFilter = 'new' | 'preparing' | 'ready' | 'all';

interface KitchenMenuEntry {
  id: string;
  name: string;
  category: string;
  isVeg: boolean;
  prepTime: number;
  imageUrl: string;
  imageData: string;
  available: boolean;
}

interface KitchenTicket {
  id: string;
  tableId: string;
  items: OrderItem[];
  note: string;
  status: Exclude<OrderStatus, 'paid'>;
  createdAt: Timestamp | null;
}

function KitchenContent() {
  const { staffRole, signOutUser } = useAuth();
  const { settings } = useSettings();
  const { nowMs, applyServerTimestampSample } = useSyncedClock();
  const { navigate } = useRouter();
  const { showToast } = useToast();

  useWakeLock(true);

  const [menuItems, setMenuItems] = useState<KitchenMenuEntry[]>([]);
  const [activeOrders, setActiveOrders] = useState<KitchenTicket[]>([]);
  const [calls, setCalls] = useState<WaiterCall[]>([]);

  const [filter, setFilter] = useState<KitchenFilter>('all');
  const [stockSearch, setStockSearch] = useState('');
  const [soundUnlocked, setSoundUnlocked] = useState(() => isAudioAlertsUnlocked());
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [newOrderPopup, setNewOrderPopup] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [busyMenuId, setBusyMenuId] = useState<string | null>(null);

  const knownOrderIdsRef = useRef<Set<string>>(new Set());
  const prevStatusesRef = useRef<Map<string, OrderStatus>>(new Map());
  const initialOrdersLoadedRef = useRef(false);
  const clockSampledRef = useRef(false);
  const soundEnabledRef = useRef(soundEnabled);
  const soundUnlockedRef = useRef(soundUnlocked);
  soundEnabledRef.current = soundEnabled;
  soundUnlockedRef.current = soundUnlocked;

  // Kitchen menu listener: names, availability, prepTime, photos (never prices)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const unsub = onSnapshot(
      collection(db, 'menu'),
      (snap) => {
        const list: KitchenMenuEntry[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name || ''),
            category: String(data.category || 'Mains'),
            isVeg: Boolean(data.isVeg),
            prepTime: Number(data.prepTime || 15),
            imageUrl: String(data.imageUrl || ''),
            imageData: typeof data.imageData === 'string' ? data.imageData : '',
            available: Boolean(data.available),
          };
        });
        list.sort((a, b) => {
          if (a.available !== b.available) return a.available ? 1 : -1;
          return a.name.localeCompare(b.name);
        });
        setMenuItems(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'menu');
        } catch {
          // Handled safely
        }
      }
    );
    return () => unsub();
  }, []);

  // Active kitchen orders listener on isolated kitchenOrders projection (status != paid)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const q = query(collection(db, 'kitchenOrders'), where('status', '!=', 'paid'));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: KitchenTicket[] = snap.docs.map((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          const rawStatus = data.status as OrderStatus;
          const status: KitchenTicket['status'] =
            rawStatus === 'preparing' || rawStatus === 'ready' || rawStatus === 'served'
              ? rawStatus
              : 'new';
          return {
            id: d.id,
            tableId: String(data.tableId || ''),
            items: Array.isArray(data.items) ? (data.items as OrderItem[]) : [],
            note: String(data.note || ''),
            status,
            createdAt: (data.createdAt as Timestamp | null) ?? null,
          };
        });

        list.sort((a, b) => {
          const da = toDate(a.createdAt)?.getTime() ?? Date.now();
          const dbTime = toDate(b.createdAt)?.getTime() ?? Date.now();
          return da - dbTime;
        });

        const nowSnap = Date.now();
        list.forEach((order) => {
          const prevStatus = prevStatusesRef.current.get(order.id);
          if (
            prevStatus &&
            prevStatus !== order.status &&
            (order.status === 'ready' || order.status === 'served')
          ) {
            recordOrderDoneTime(order.id, nowSnap);
          }
        });

        if (initialOrdersLoadedRef.current) {
          const brandNew = list.filter(
            (o) => !knownOrderIdsRef.current.has(o.id) && o.status === 'new'
          );
          if (brandNew.length > 0) {
            const latest = brandNew[brandNew.length - 1];
            const latestCreated = toDate(latest.createdAt)?.getTime();
            if (!clockSampledRef.current && latestCreated) {
              clockSampledRef.current = true;
              applyServerTimestampSample(latestCreated);
            }
            setNewOrderPopup(`New order — Table ${latest.tableId}`);
            if (soundEnabledRef.current && soundUnlockedRef.current) {
              playNotificationSound('new-order');
            }
          }
        } else {
          initialOrdersLoadedRef.current = true;
        }

        const nextStatusMap = new Map<string, OrderStatus>();
        list.forEach((o) => nextStatusMap.set(o.id, o.status));
        prevStatusesRef.current = nextStatusMap;

        knownOrderIdsRef.current = new Set(list.map((o) => o.id));
        setActiveOrders(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'kitchenOrders');
        } catch {
          // Logged cleanly
        }
      }
    );
    return () => unsub();
  }, [applyServerTimestampSample]);

  // Dismiss new order popup after 4 seconds
  useEffect(() => {
    if (!newOrderPopup) return;
    const t = setTimeout(() => setNewOrderPopup(null), 4000);
    return () => clearTimeout(t);
  }, [newOrderPopup]);

  // Unresolved waiter calls listener
  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    const q = query(collection(db, 'calls'), where('done', '==', false));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: WaiterCall[] = snap.docs.map((d) => {
          const data = d.data({ serverTimestamps: 'estimate' });
          return {
            id: d.id,
            tableId: String(data.tableId || ''),
            uid: '',
            done: Boolean(data.done),
            createdAt: (data.createdAt as Timestamp | null) ?? null,
          };
        });
        list.sort((a, b) => {
          const da = toDate(a.createdAt)?.getTime() ?? 0;
          const dbTime = toDate(b.createdAt)?.getTime() ?? 0;
          return da - dbTime;
        });
        setCalls(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'calls');
        } catch {
          // Logged cleanly
        }
      }
    );
    return () => unsub();
  }, []);

  const menuMap = useMemo(() => {
    const map = new Map<string, KitchenMenuEntry>();
    menuItems.forEach((m) => map.set(m.id, m));
    return map;
  }, [menuItems]);

  const filteredOrders = useMemo(() => {
    if (filter === 'new') return activeOrders.filter((o) => o.status === 'new');
    if (filter === 'preparing') return activeOrders.filter((o) => o.status === 'preparing');
    if (filter === 'ready') return activeOrders.filter((o) => o.status === 'ready');
    return activeOrders;
  }, [activeOrders, filter]);

  const filteredMenu = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    if (!q) return menuItems;
    return menuItems.filter(
      (item) =>
        item.name.toLowerCase().includes(q) || item.category.toLowerCase().includes(q)
    );
  }, [menuItems, stockSearch]);

  const handleUnlockSound = async () => {
    const ok = await unlockAudioAlerts();
    setSoundUnlocked(true);
    setSoundEnabled(true);
    if (ok) {
      showToast('Sound alerts enabled.');
    }
  };

  const handleAdvanceStatus = async (
    orderId: string,
    nextStatus: 'preparing' | 'ready' | 'served'
  ) => {
    if (busyOrderId === orderId) return;
    setBusyOrderId(orderId);
    try {
      if (nextStatus === 'ready' || nextStatus === 'served') {
        recordOrderDoneTime(orderId, nowMs);
      }
      await updateDoc(doc(db, 'kitchenOrders', orderId), {
        status: nextStatus,
      });
    } catch (err) {
      showToast('Could not update order.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `kitchenOrders/${orderId}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleResolveCall = async (callId: string) => {
    try {
      await updateDoc(doc(db, 'calls', callId), { done: true });
      showToast('Waiter call cleared.');
    } catch (err) {
      showToast('Could not clear waiter call.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `calls/${callId}`);
      } catch {
        // Logged
      }
    }
  };

  const handleToggleAvailable = async (item: KitchenMenuEntry) => {
    if (busyMenuId === item.id) return;
    setBusyMenuId(item.id);
    try {
      await updateDoc(doc(db, 'menu', item.id), { available: !item.available });
      showToast(`${item.name} marked ${!item.available ? 'available' : 'sold out'}.`);
    } catch (err) {
      showToast('Could not update item status.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `menu/${item.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyMenuId(null);
    }
  };

  const counts = useMemo(
    () => ({
      newCount: activeOrders.filter((o) => o.status === 'new').length,
      preparing: activeOrders.filter((o) => o.status === 'preparing').length,
      ready: activeOrders.filter((o) => o.status === 'ready').length,
      all: activeOrders.length,
    }),
    [activeOrders]
  );

  const globalPrepTime = settings.prepTime || 15;

  return (
    <div className="min-h-screen bg-white dark:bg-black text-black dark:text-white">
      <OfflineBanner />

      {/* 4-second New Order Popup */}
      <div className="fixed top-4 inset-x-0 z-[80] flex justify-center pointer-events-none px-4">
        <AnimatePresence>
          {newOrderPopup && (
            <motion.div
              key="kitchen-new-order-popup"
              initial={{ opacity: 0, y: -16, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.96 }}
              transition={APPLE_SPRING}
              className="pointer-events-auto max-w-[calc(100vw-2rem)] rounded-full bg-black text-white dark:bg-white dark:text-black px-5 py-2.5 shadow-2xl border border-neutral-800 dark:border-neutral-200 flex items-center gap-2.5 text-sm font-semibold"
            >
              <span className="h-2.5 w-2.5 rounded-full live-dot shrink-0" />
              <span className="truncate">{newOrderPopup}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Frosted Sticky Kitchen Header */}
      <header className="sticky top-0 z-30 backdrop-blur-xl bg-white/85 dark:bg-black/85 border-b border-neutral-200 dark:border-neutral-800 pt-safe">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="md" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <h1 className="text-sm sm:text-lg font-bold tracking-tight truncate max-w-[160px] sm:max-w-none">
                  {settings.name} · Kitchen
                </h1>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-[11px] font-bold live-text whitespace-nowrap">
                  <span className="h-1.5 w-1.5 rounded-full live-dot" />
                  LIVE
                </span>
                <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums whitespace-nowrap">
                  {activeOrders.length} active
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {!soundUnlocked ? (
              <button
                type="button"
                onClick={() => void handleUnlockSound()}
                className="spring-transition min-h-[40px] px-3 sm:px-3.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1.5 active:scale-95 whitespace-nowrap"
              >
                <Volume2 className="h-3.5 w-3.5 shrink-0" />
                <span>Tap to enable sound alerts</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSoundEnabled((s) => !s)}
                aria-label={soundEnabled ? 'Mute alert sound' : 'Unmute alert sound'}
                className="min-h-[40px] min-w-[40px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center gap-1.5 text-xs font-medium"
              >
                {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                <span className="hidden sm:inline">{soundEnabled ? 'Sound on' : 'Muted'}</span>
              </button>
            )}

            <ThemeToggle compact />

            <PWAInstallButton compact />

            {staffRole === 'owner' && (
              <button
                type="button"
                onClick={() => navigate(`${STAFF_BASE_PATH}/admin`)}
                className="min-h-[40px] px-3 sm:px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Owner</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void signOutUser()}
              aria-label="Sign out"
              className="min-h-[40px] px-3 sm:px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="max-w-7xl mx-auto px-3 sm:px-6 pb-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'new', label: `New (${counts.newCount})` },
              { id: 'preparing', label: `Preparing (${counts.preparing})` },
              { id: 'ready', label: `Ready (${counts.ready})` },
              { id: 'all', label: `All active (${counts.all})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`relative spring-transition active:scale-[0.97] min-h-[40px] px-4 rounded-full text-xs font-medium border whitespace-nowrap tabular-nums ${
                  active
                    ? 'border-transparent text-white dark:text-black'
                    : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:text-black dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="kitchen-filter-pill"
                    transition={APPLE_SPRING}
                    className="absolute inset-0 rounded-full bg-black dark:bg-white"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-6 py-6 space-y-8">
        {/* Pinned Waiter Calls */}
        <AnimatePresence initial={false}>
          {calls.length > 0 && (
            <motion.section
              key="kitchen-waiter-calls"
              aria-label="Waiter calls"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: APPLE_EASE }}
              className="space-y-2.5"
            >
              <h2 className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                Waiter calls ({calls.length})
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <AnimatePresence mode="popLayout" initial={false}>
                  {calls.map((call) => (
                    <motion.div
                      key={call.id}
                      layout="position"
                      initial={{ opacity: 0, y: 10, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.94, y: -6 }}
                      transition={{ duration: 0.2, ease: APPLE_EASE }}
                      className="card-hover rounded-[18px] border border-black dark:border-white bg-neutral-50 dark:bg-neutral-950 p-4 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5">
                        <Bell className="h-4 w-4 shrink-0" />
                        <div>
                          <p className="text-sm font-bold">Table {call.tableId}</p>
                          <p className="text-[11px] font-normal text-neutral-500 tabular-nums">
                            {formatTimeShort(call.createdAt)}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleResolveCall(call.id)}
                        className="spring-transition min-h-[40px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-95"
                      >
                        Done
                      </button>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Active Kitchen Tickets */}
        <section aria-label="Active orders" className="space-y-4">
          {filteredOrders.length === 0 ? (
            <div className="fade-enter rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-12 text-center space-y-2">
              <p className="text-lg font-semibold tracking-tight">Kitchen is clear</p>
              <p className="text-sm text-neutral-500 dark:text-neutral-400">
                New table orders appear here live.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
              <AnimatePresence mode="popLayout" initial={false}>
                {filteredOrders.map((order) => {
                const lines = order.items.map((entry) => {
                  const menu = menuMap.get(entry.id);
                  return {
                    id: entry.id,
                    name: menu?.name || 'Item unavailable',
                    qty: clampOrderQuantity(entry.qty),
                  };
                });
                const inspection = inspectOrderItems(order.items, menuMap);

                const countdown = computeOrderCountdown(order, globalPrepTime, nowMs);
                const isNew = order.status === 'new';

                const nextAction: {
                  label: string;
                  next: 'preparing' | 'ready' | 'served';
                } | null =
                  order.status === 'new'
                    ? { label: 'Start preparing', next: 'preparing' }
                    : order.status === 'preparing'
                    ? { label: 'Mark ready', next: 'ready' }
                    : order.status === 'ready'
                    ? { label: 'Mark served', next: 'served' }
                    : null;

                return (
                  <motion.article
                    key={order.id}
                    layout="position"
                    initial={{ opacity: 0, y: 12, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.95, y: -8 }}
                    transition={{ duration: 0.22, ease: APPLE_EASE }}
                    className={`card-hover rounded-[22px] border p-4 sm:p-5 flex flex-col justify-between gap-4 spring-transition ${
                      isNew
                        ? 'live-glow-card'
                        : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xl sm:text-2xl font-bold tracking-tight">
                              Table {order.tableId}
                            </span>
                            {isNew && (
                              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white dark:bg-black border border-neutral-300 dark:border-neutral-700 text-[11px] font-bold live-text whitespace-nowrap">
                                <span className="h-1.5 w-1.5 rounded-full live-dot" />
                                LIVE
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums mt-0.5">
                            #{order.id.slice(-5).toUpperCase()} · {formatTimeShort(order.createdAt)} ·{' '}
                            <span className="capitalize">
                              {order.status === 'new' ? 'New' : order.status}
                            </span>
                          </p>
                        </div>

                        {/* Live Per-Second Countdown Timer */}
                        <div className="shrink-0 text-right">
                          {countdown.late ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black text-white dark:bg-white dark:text-black text-xs font-bold tabular-nums">
                              {countdown.isLive && (
                                <span className="h-1.5 w-1.5 rounded-full live-dot shrink-0" />
                              )}
                              <span>{countdown.label}</span>
                            </span>
                          ) : countdown.state === 'done' ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-600 dark:text-neutral-300 tabular-nums">
                              {countdown.label}
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-sm tabular-nums ${
                                countdown.urgent
                                  ? 'border-black dark:border-white font-bold text-black dark:text-white'
                                  : 'border-neutral-200 dark:border-neutral-800 font-medium text-neutral-700 dark:text-neutral-300'
                              }`}
                            >
                              {countdown.label}
                            </span>
                          )}
                        </div>
                      </div>

                      {inspection.suspicious && (
                        <div className="rounded-[12px] border border-black dark:border-white px-3 py-2 text-[11px] font-medium">
                          Check this order — {inspection.reasons.join(' · ')}
                        </div>
                      )}

                      {/* Items (names + quantities only) */}
                      <ul className="divide-y divide-neutral-100 dark:divide-neutral-900 border-t border-b border-neutral-100 dark:border-neutral-900">
                        {lines.map((line, idx) => (
                          <li
                            key={`${line.id}-${idx}`}
                            className="py-2.5 flex items-center justify-between gap-2 text-sm"
                          >
                            <span className="font-medium">
                              <span className="tabular-nums font-semibold mr-2">{line.qty}×</span>
                              {line.name}
                            </span>
                          </li>
                        ))}
                      </ul>

                      {/* Highlighted customer note */}
                      {order.note && (
                        <div className="rounded-[14px] border border-black dark:border-white bg-neutral-100 dark:bg-neutral-900 p-3.5 text-xs text-black dark:text-white leading-relaxed">
                          <span className="font-semibold uppercase tracking-wide text-[10px] block mb-0.5">
                            Customer note
                          </span>
                          <span className="font-medium">{order.note}</span>
                        </div>
                      )}
                    </div>

                    {/* Kitchen status step */}
                    {nextAction ? (
                      <button
                        type="button"
                        disabled={busyOrderId === order.id}
                        onClick={() => void handleAdvanceStatus(order.id, nextAction.next)}
                        className="spring-transition w-full min-h-[48px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-[0.98] disabled:opacity-50"
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          <motion.span
                            key={busyOrderId === order.id ? 'updating' : nextAction.label}
                            initial={{ opacity: 0, y: 3 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -3 }}
                            transition={{ duration: 0.14, ease: APPLE_EASE }}
                            className="inline-block"
                          >
                            {busyOrderId === order.id ? 'Updating...' : nextAction.label}
                          </motion.span>
                        </AnimatePresence>
                      </button>
                    ) : (
                      <div className="min-h-[44px] rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center text-xs font-medium text-neutral-500">
                        Served
                      </div>
                    )}
                  </motion.article>
                );
              })}
              </AnimatePresence>
            </div>
          )}
        </section>

        {/* Quick Sold out / Available Menu Stock List (no prices) */}
        <section
          aria-label="Menu availability"
          className="pt-6 border-t border-neutral-200 dark:border-neutral-800 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Menu availability</h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Mark dishes sold out or available live across guest menus.
              </p>
            </div>
            <div className="relative sm:w-64">
              <Search className="h-3.5 w-3.5 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={stockSearch}
                onChange={(e) => setStockSearch(e.target.value)}
                placeholder="Filter dishes..."
                className="w-full min-h-[40px] pl-9 pr-3 rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white"
              />
            </div>
          </div>

          {filteredMenu.length === 0 ? (
            <p className="text-xs text-neutral-500 py-4">No dishes found.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredMenu.map((item) => {
                const photoSrc = getMenuPhotoSrc(item);
                return (
                  <div
                    key={item.id}
                    className={`card-hover rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-3 flex items-center justify-between gap-3 ${
                      !item.available ? 'opacity-70' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-14 aspect-[4/3] rounded-[10px] overflow-hidden bg-neutral-100 dark:bg-neutral-900 shrink-0">
                        {photoSrc ? (
                          <img
                            src={photoSrc}
                            alt={item.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <DishFallbackArt name={item.name} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <VegMark isVeg={item.isVeg} />
                          <p className="text-sm font-medium truncate">{item.name}</p>
                        </div>
                        <p className="text-[11px] text-neutral-500 truncate">{item.category}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyMenuId === item.id}
                      onClick={() => void handleToggleAvailable(item)}
                      className={`spring-transition min-h-[38px] px-3.5 rounded-full border text-xs font-medium shrink-0 active:scale-95 disabled:opacity-50 ${
                        item.available
                          ? 'border-neutral-300 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-900'
                          : 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                      }`}
                    >
                      {item.available ? 'Available' : 'Sold out'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export default function KitchenPage() {
  return (
    <StaffAccessGate allowedRoles={['owner', 'kitchen']}>
      <KitchenContent />
    </StaffAccessGate>
  );
}
