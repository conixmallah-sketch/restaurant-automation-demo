import React, { useMemo, useRef, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { ArrowUpRight, Bell, Check, ChevronDown, Receipt, Star, Volume2, VolumeX, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import { logOwnerAction } from '../../lib/auditLog';
import type { PaymentDueTable } from '../../lib/paymentDue';
import { buildLiveOrdersNewestFirstFeed } from '../../lib/liveOrderSort';
import type { TableCombinedGroup } from '../../lib/tableGrouping';
import { closeAndResetTableSession } from '../../lib/tableSessions';
import {
  computeOrderCountdown,
  computeOrderTotal,
  formatINR,
  formatTimeShort,
  inspectOrderItems,
  recordOrderDoneTime,
} from '../../lib/utils';
import type {
  MenuItem,
  Order,
  PayMethod,
  RestaurantSettings,
  WaiterCall,
} from '../../types';
import { useToast } from '../ui/Common';
import { AnimatedNumber, APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

export function AdminLiveTab({
  settings,
  activeOrders,
  tableGroups,
  newlyArrivedOrderIds,
  kitchenOrderIds,
  todayPaidSales,
  calls,
  menuMap,
  avgRating,
  reviewCount,
  nowMs,
  soundUnlocked,
  soundEnabled,
  onUnlockSound,
  onToggleSound,
  paymentDueMap,
  unpaidServedCount,
  onOpenUnpaidList,
  onConfirmPaymentReceived,
  onPayOrders,
  onResolveCall,
}: {
  settings: RestaurantSettings;
  activeOrders: Order[];
  tableGroups: TableCombinedGroup[];
  newlyArrivedOrderIds?: Set<string>;
  kitchenOrderIds: Set<string>;
  todayPaidSales: number;
  calls: WaiterCall[];
  menuMap: Map<string, MenuItem>;
  avgRating: number;
  reviewCount: number;
  nowMs: number;
  soundUnlocked: boolean;
  soundEnabled: boolean;
  onUnlockSound: () => void;
  onToggleSound: () => void;
  paymentDueMap: Map<string, PaymentDueTable>;
  unpaidServedCount: number;
  onOpenUnpaidList: () => void;
  onConfirmPaymentReceived: (table: PaymentDueTable, payMethod: Exclude<PayMethod, ''>) => void;
  onPayOrders: (
    ordersToPay: Order[],
    tableId: string,
    payMethod: Exclude<PayMethod, ''>,
    options?: {
      resolveTableCalls?: boolean;
      dueSignature?: string;
      dueSinceMs?: number;
      orderLabel?: string;
    }
  ) => void;
  onResolveCall: (call: WaiterCall) => void;
}) {
  const { showToast } = useToast();
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [showTableWiseCheckout, setShowTableWiseCheckout] = useState(true);
  const [clearPayMethod, setClearPayMethod] = useState<Exclude<PayMethod, ''>>('counter');
  const [busy, setBusy] = useState(false);
  const [resettingSessionTableId, setResettingSessionTableId] = useState<string | null>(null);
  const actionLockRef = useRef(false);

  const prepMinutes = settings.prepTime || 15;

  const tableIds = useMemo(
    () => Array.from({ length: Math.max(1, settings.numberOfTables) }, (_, idx) => String(idx + 1)),
    [settings.numberOfTables]
  );

  const tableGroupsMap = useMemo(
    () => new Map(tableGroups.map((g) => [g.tableId, g])),
    [tableGroups]
  );

  const hasPendingOrderTimestamp = useMemo(
    () => activeOrders.some((o) => !o.createdAt),
    [activeOrders]
  );
  const feedFallbackMs = hasPendingOrderTimestamp ? nowMs : 0;

  const liveOrderFeed = useMemo(
    () => buildLiveOrdersNewestFirstFeed(activeOrders, menuMap, tableGroups, feedFallbackMs),
    [activeOrders, menuMap, tableGroups, feedFallbackMs]
  );

  const overflowTableIds = useMemo(() => {
    const validSet = new Set(tableIds);
    const extra = new Set<string>();
    activeOrders.forEach((o) => {
      if (o.tableId && !validSet.has(o.tableId)) extra.add(o.tableId);
    });
    calls.forEach((c) => {
      if (c.tableId && !validSet.has(c.tableId)) extra.add(c.tableId);
    });
    return Array.from(extra).sort((a, b) => Number(a) - Number(b));
  }, [tableIds, activeOrders, calls]);

  const ordersByTable = useMemo(() => {
    const map = new Map<string, Order[]>();
    liveOrderFeed.forEach(({ order }) => {
      const list = map.get(order.tableId) || [];
      list.push(order);
      map.set(order.tableId, list);
    });
    return map;
  }, [liveOrderFeed]);

  const callsByTable = useMemo(() => {
    const map = new Map<string, WaiterCall[]>();
    calls.forEach((c) => {
      const list = map.get(c.tableId) || [];
      list.push(c);
      map.set(c.tableId, list);
    });
    return map;
  }, [calls]);

  const freeTablesCount = useMemo(() => {
    return tableIds.filter((id) => {
      const hasOrders = (ordersByTable.get(id)?.length || 0) > 0;
      const hasCalls = (callsByTable.get(id)?.length || 0) > 0;
      return !hasOrders && !hasCalls;
    }).length;
  }, [tableIds, ordersByTable, callsByTable]);

  const selectedGroup = selectedTable ? tableGroupsMap.get(selectedTable) : undefined;
  const selectedOrders = selectedTable ? ordersByTable.get(selectedTable) || [] : [];
  const selectedCalls = selectedTable ? callsByTable.get(selectedTable) || [] : [];
  const selectedDueInfo = selectedTable ? paymentDueMap.get(selectedTable) : undefined;
  const selectedTotal = selectedGroup
    ? selectedGroup.tableTotal
    : selectedOrders.reduce((sum, o) => sum + computeOrderTotal(o.items, menuMap).total, 0);

  const openTableDrawer = (tableId: string) => {
    const tableOrders = ordersByTable.get(tableId) || [];
    const preferredMethod = tableOrders.find((o) => o.payMethod)?.payMethod;
    setClearPayMethod(preferredMethod === 'cash' ? 'cash' : 'counter');
    setShowTableWiseCheckout(true);
    setSelectedTable(tableId);
  };

  const handleOrderStatus = async (order: Order, next: Order['status']) => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusy(true);
    try {
      if (next === 'ready' || next === 'served' || next === 'paid') {
        recordOrderDoneTime(order.id, nowMs);
      }
      const batch = writeBatch(db);
      batch.update(doc(db, 'orders', order.id), {
        status: next,
      });
      if (kitchenOrderIds.has(order.id)) {
        batch.update(doc(db, 'kitchenOrders', order.id), {
          status: next,
        });
      } else {
        batch.set(doc(db, 'kitchenOrders', order.id), {
          orderId: order.id,
          tableId: order.tableId,
          items: order.items,
          note: order.note,
          status: next,
          createdAt: order.createdAt ?? serverTimestamp(),
        });
      }
      await batch.commit();
      void logOwnerAction(
        'order_status_updated',
        order.id,
        `Table ${order.tableId} order updated to ${next}`
      );
      showToast(`Table ${order.tableId} updated.`);
    } catch (err) {
      showToast('Could not update order status.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      actionLockRef.current = false;
      setBusy(false);
    }
  };

  const handleClearTable = () => {
    if (
      actionLockRef.current ||
      !selectedTable ||
      (selectedOrders.length === 0 && selectedCalls.length === 0)
    ) {
      return;
    }
    const tableId = selectedTable;
    const ordersToClear = selectedOrders;
    const callsToClear = selectedCalls;
    const method = clearPayMethod;

    setSelectedTable(null);

    if (ordersToClear.length > 0) {
      onPayOrders(ordersToClear, tableId, method, {
        resolveTableCalls: true,
      });
      return;
    }

    // Calls-only table clear
    actionLockRef.current = true;
    const batch = writeBatch(db);
    callsToClear.forEach((call) => {
      batch.update(doc(db, 'calls', call.id), { done: true });
    });
    void batch
      .commit()
      .then(() => {
        showToast(`Table ${tableId} waiter call cleared.`);
      })
      .catch((err) => {
        showToast('Could not clear waiter call.');
        try {
          handleFirestoreError(err, OperationType.WRITE, 'calls');
        } catch {
          // Logged
        }
      })
      .finally(() => {
        actionLockRef.current = false;
      });
  };

  const handleResetTableSession = async (tableId: string) => {
    if (actionLockRef.current || resettingSessionTableId) return;
    actionLockRef.current = true;
    setResettingSessionTableId(tableId);
    try {
      await closeAndResetTableSession(tableId);
      showToast(
        `Table ${tableId} session closed & reset. Previous customer links are now expired.`
      );
    } catch (err) {
      showToast('Could not reset table session.');
      try {
        handleFirestoreError(err, OperationType.WRITE, `tableStates/${tableId}`);
      } catch {
        // Logged
      }
    } finally {
      actionLockRef.current = false;
      setResettingSessionTableId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sound Alert Unlock / Toggle Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Live floor</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            Target prep time: {prepMinutes} min
          </p>
        </div>

        {!soundUnlocked ? (
          <button
            type="button"
            onClick={onUnlockSound}
            className="spring-transition min-h-[42px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center gap-2 active:scale-95"
          >
            <Volume2 className="h-4 w-4 shrink-0" />
            <span>Tap to enable sound alerts</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleSound}
            className="spring-transition min-h-[40px] px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
          >
            {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>{soundEnabled ? 'Sound alerts on' : 'Sound muted'}</span>
          </button>
        )}
      </div>

      {/* Top Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Today&apos;s sales</span>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-[10px] font-bold live-text">
              <span className="h-1.5 w-1.5 rounded-full live-dot" />
              LIVE
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber
              value={todayPaidSales}
              formatter={(n) => formatINR(Math.round(n))}
            />
          </p>
        </div>

        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-4 sm:p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Active orders</span>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber value={activeOrders.length} />
          </p>
        </div>

        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-4 sm:p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Free tables</span>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber value={freeTablesCount} />{' '}
            <span className="font-normal text-neutral-500 dark:text-neutral-400">/ {tableIds.length}</span>
          </p>
        </div>

        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-4 sm:p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Average rating</span>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-2xl font-bold tracking-tight tabular-nums">
              {reviewCount > 0 ? (
                <AnimatedNumber value={avgRating} formatter={(n) => n.toFixed(1)} />
              ) : (
                '—'
              )}
            </span>
            {reviewCount > 0 && (
              <span className="inline-flex items-center gap-1 text-xs font-normal text-neutral-500 tabular-nums">
                <Star className="h-3.5 w-3.5 fill-current text-black dark:text-white" />
                ({reviewCount})
              </span>
            )}
          </div>
        </div>

        <div
          className={`card-hover col-span-2 sm:col-span-1 rounded-[20px] border p-4 sm:p-5 flex flex-col justify-between ${
            unpaidServedCount > 0
              ? 'border-black dark:border-white bg-neutral-100/80 dark:bg-neutral-900/70'
              : 'border-neutral-200 dark:border-neutral-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">
              Unpaid served orders
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold tracking-tight tabular-nums">
              <AnimatedNumber value={unpaidServedCount} />
            </span>
            <button
              type="button"
              onClick={onOpenUnpaidList}
              className="spring-transition active:scale-95 text-xs font-semibold underline underline-offset-4 inline-flex items-center gap-0.5 hover:opacity-75 whitespace-nowrap"
            >
              <span>View list</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Live Orders Feed (Newest Orders First) */}
      <section aria-label="Live Orders" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full live-dot" />
            <h3 className="text-lg font-bold tracking-tight">Live Orders</h3>
            <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
              · Newest first
            </span>
          </div>
          <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {liveOrderFeed.length} {liveOrderFeed.length === 1 ? 'order' : 'orders'}
          </span>
        </div>

        {liveOrderFeed.length === 0 ? (
          <div className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 px-4 py-3 text-xs text-neutral-500 dark:text-neutral-400">
            No live orders right now. New incoming orders appear at the top automatically.
          </div>
        ) : (
          <div className="space-y-3">
            <AnimatePresence mode="popLayout" initial={false}>
              {liveOrderFeed.map((entry) => {
                const { order, customerLabel, shortOrderId, lines, total } = entry;
                const isNewlyArrived = Boolean(newlyArrivedOrderIds?.has(order.id));
                const countdown = computeOrderCountdown(order, prepMinutes, nowMs);
                const orderMethod: Exclude<PayMethod, ''> =
                  order.payMethod === 'cash' ? 'cash' : 'counter';
                const tableOrderCount = ordersByTable.get(order.tableId)?.length || 1;
                const nextAction: { label: string; next: Order['status'] } | null =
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
                    initial={{ opacity: 0, y: -14, scale: 0.99 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.97 }}
                    transition={{ duration: 0.24, ease: APPLE_EASE }}
                    className={`rounded-[22px] border p-4 sm:p-5 space-y-3 transition-colors duration-300 ${
                      isNewlyArrived
                        ? 'border-2 border-black dark:border-white bg-[#F5F5F7] dark:bg-neutral-900'
                        : order.status === 'new'
                        ? 'live-glow-card'
                        : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {isNewlyArrived && (
                            <span className="badge-pop px-2 py-0.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-[10px] font-bold tracking-wider">
                              NEW
                            </span>
                          )}
                          <span className="text-sm sm:text-base font-bold tracking-tight">
                            Table {order.tableId}
                          </span>
                          <span className="text-xs font-normal text-neutral-700 dark:text-neutral-300">
                            {customerLabel}
                          </span>
                          <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
                            Order #{shortOrderId}
                          </span>
                          {order.status === 'new' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white dark:bg-black border border-neutral-300 dark:border-neutral-700 text-[10px] font-bold live-text">
                              <span className="h-1.5 w-1.5 rounded-full live-dot" />
                              LIVE
                            </span>
                          )}
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-[11px] font-normal capitalize text-neutral-700 dark:text-neutral-300">
                            {order.status === 'new' ? 'Received' : order.status}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
                          <span>Placed at {formatTimeShort(order.createdAt)}</span>
                          <span>·</span>
                          <span
                            className={
                              countdown.late || countdown.urgent
                                ? 'font-bold text-black dark:text-white'
                                : 'font-normal'
                            }
                          >
                            {countdown.label}
                          </span>
                          {order.billRequested && (
                            <>
                              <span>·</span>
                              <span className="font-bold text-black dark:text-white">
                                Bill req. (
                                {order.payMethod === 'cash'
                                  ? 'Cash at table'
                                  : 'Pay at counter'}
                                )
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <span className="text-base font-bold tracking-tight tabular-nums shrink-0">
                        {formatINR(total)}
                      </span>
                    </div>

                    <div className="border-t border-neutral-200/80 dark:border-neutral-800/80 pt-2.5 space-y-1">
                      {(() => {
                        const inspection = inspectOrderItems(order.items, menuMap);
                        return inspection.suspicious ? (
                          <div className="rounded-[12px] border border-black dark:border-white px-2.5 py-1.5 mb-1.5 text-[11px] font-medium">
                            Check this order — {inspection.reasons.join(' · ')}
                          </div>
                        ) : null;
                      })()}
                      {lines.map((line) => (
                        <div
                          key={line.id}
                          className="flex items-center justify-between gap-2 text-xs text-neutral-700 dark:text-neutral-300"
                        >
                          <span className="truncate">
                            {line.qty}× {line.name}
                          </span>
                          <span className="tabular-nums shrink-0">
                            {formatINR(line.subtotal)}
                          </span>
                        </div>
                      ))}
                      {order.note && (
                        <p className="text-[11px] text-neutral-600 dark:text-neutral-400 pt-1">
                          Note: {order.note}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openTableDrawer(order.tableId)}
                        className="spring-transition active:scale-[0.97] min-h-[36px] px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900"
                      >
                        Table details
                      </button>

                      <div className="flex flex-wrap items-center gap-2">
                        {nextAction && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleOrderStatus(order, nextAction.next)}
                            className="spring-transition active:scale-[0.97] min-h-[36px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-black text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                          >
                            {nextAction.label}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onPayOrders([order], order.tableId, orderMethod, {
                              resolveTableCalls: tableOrderCount === 1,
                              orderLabel: `${customerLabel} #${shortOrderId}`,
                            })
                          }
                          className="spring-transition active:scale-[0.97] min-h-[36px] px-3.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold"
                        >
                          Mark paid ·{' '}
                          {orderMethod === 'cash' ? 'Cash at table' : 'Pay at counter'}
                        </button>
                      </div>
                    </div>
                  </motion.article>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </section>

      {overflowTableIds.length > 0 && (
        <div className="rounded-[18px] border border-black dark:border-white bg-neutral-50 dark:bg-neutral-950 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-normal">
            Active orders or calls exist for table{overflowTableIds.length > 1 ? 's' : ''}{' '}
            <strong className="font-bold">{overflowTableIds.join(', ')}</strong> above the configured {settings.numberOfTables} tables.
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {overflowTableIds.map((tid) => (
              <button
                key={tid}
                type="button"
                onClick={() => openTableDrawer(tid)}
                className="min-h-[30px] px-2.5 rounded-full border border-black dark:border-white font-bold hover:bg-neutral-200/60 dark:hover:bg-neutral-800"
              >
                Open Table {tid}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Floor Overview Grid: EXACTLY numberOfTables tiles */}
      <section aria-label="Floor Overview" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-lg font-bold tracking-tight">Tables</h3>
          <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {tableIds.length} configured
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
          {tableIds.map((id) => {
            const tableOrders = ordersByTable.get(id) || [];
            const group = tableGroupsMap.get(id);
            const tableCalls = callsByTable.get(id) || [];
            const dueInfo = paymentDueMap.get(id);
            const isPaymentDue = Boolean(dueInfo);
            const hasNew = tableOrders.some((o) => o.status === 'new');
            const hasReady = tableOrders.some((o) => o.status === 'ready');
            const hasBill = tableOrders.some((o) => o.billRequested);
            const hasWaiter = tableCalls.length > 0;
            const occupied = tableOrders.length > 0;

            const runningTotal = group
              ? group.tableTotal
              : tableOrders.reduce((sum, o) => sum + computeOrderTotal(o.items, menuMap).total, 0);
            const activeCookingOrder =
              tableOrders.find((o) => o.status === 'new' || o.status === 'preparing') ||
              tableOrders[0];
            const countdown = activeCookingOrder
              ? computeOrderCountdown(activeCookingOrder, prepMinutes, nowMs)
              : null;

            let stateLabel = 'Free';
            if (isPaymentDue) stateLabel = dueInfo!.isOverdue ? 'Overdue' : 'Payment due';
            else if (hasNew) stateLabel = 'New order';
            else if (hasBill) stateLabel = 'Bill requested';
            else if (hasReady) stateLabel = 'Ready';
            else if (occupied) stateLabel = 'Occupied';
            else if (hasWaiter) stateLabel = 'Waiter called';

            return (
              <button
                key={id}
                type="button"
                onClick={() => openTableDrawer(id)}
                className={`card-hover spring-transition text-left rounded-[22px] p-3.5 sm:p-5 min-h-[146px] flex flex-col justify-between active:scale-[0.98] ${
                  isPaymentDue
                    ? 'border-2 border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                    : hasNew
                    ? 'live-glow-card border-2'
                    : hasBill
                    ? 'border-2 border-black dark:border-white bg-neutral-100 dark:bg-neutral-900'
                    : occupied
                    ? 'border border-black/80 dark:border-white/80 bg-neutral-50 dark:bg-neutral-950'
                    : 'border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black hover:border-neutral-400 dark:hover:border-neutral-600'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-base sm:text-lg font-bold tracking-tight tabular-nums">
                    Table {id}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {hasWaiter && (
                      <span
                        title="Waiter called"
                        className={`h-6 w-6 rounded-full flex items-center justify-center ${
                          isPaymentDue
                            ? 'bg-white text-black dark:bg-black dark:text-white'
                            : 'bg-black text-white dark:bg-white dark:text-black'
                        }`}
                      >
                        <Bell className="h-3 w-3" />
                      </span>
                    )}
                    {isPaymentDue ? (
                      <span className="px-2 py-0.5 rounded-full bg-white text-black dark:bg-black dark:text-white text-[10px] font-bold tracking-wider">
                        PAY
                      </span>
                    ) : (
                      hasNew && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white dark:bg-black border border-neutral-300 dark:border-neutral-700 text-[10px] font-bold live-text">
                          <span className="h-1.5 w-1.5 rounded-full live-dot" />
                          LIVE
                        </span>
                      )
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <p
                      className={`text-xs ${
                        isPaymentDue
                          ? dueInfo!.isOverdue
                            ? 'font-bold text-white dark:text-black'
                            : 'font-semibold text-neutral-200 dark:text-neutral-800'
                          : occupied || hasWaiter
                          ? 'font-semibold text-black dark:text-white'
                          : 'font-normal text-neutral-400 dark:text-neutral-600'
                      }`}
                    >
                      {stateLabel}
                    </p>
                    {isPaymentDue && dueInfo!.billRequested ? (
                      <span className="text-[10px] font-normal text-neutral-300 dark:text-neutral-700 truncate">
                        {dueInfo!.chosenPayMethod === 'counter'
                          ? 'Pay at counter'
                          : dueInfo!.chosenPayMethod === 'cash'
                          ? 'Cash at table'
                          : 'Bill req.'}
                      </span>
                    ) : (
                      group &&
                      group.orderCount > 1 && (
                        <span className="text-[10px] font-normal text-neutral-500 dark:text-neutral-400 tabular-nums truncate">
                          {group.orderCount} orders
                        </span>
                      )
                    )}
                  </div>

                  {isPaymentDue && dueInfo ? (
                    <div className="flex items-baseline justify-between gap-1.5 pt-1 border-t border-white/20 dark:border-black/20">
                      <span className="text-sm sm:text-base font-bold tabular-nums">
                        {formatINR(dueInfo.total)}
                      </span>
                      <span
                        className={`text-[11px] tabular-nums truncate ${
                          dueInfo.isOverdue
                            ? 'font-bold text-white dark:text-black'
                            : 'text-neutral-300 dark:text-neutral-700 font-normal'
                        }`}
                      >
                        {dueInfo.isOverdue ? `Overdue · ${dueInfo.waitingMmSs}` : dueInfo.waitingMmSs}
                      </span>
                    </div>
                  ) : occupied && countdown ? (
                    <div className="flex items-baseline justify-between gap-1.5 pt-1 border-t border-neutral-200/70 dark:border-neutral-800">
                      <span className="text-sm sm:text-base font-bold tabular-nums">
                        {formatINR(runningTotal)}
                      </span>
                      <span
                        className={`text-[11px] tabular-nums truncate ${
                          countdown.late
                            ? 'px-1.5 py-0.5 rounded bg-black text-white dark:bg-white dark:text-black font-bold'
                            : countdown.urgent
                            ? 'font-bold text-black dark:text-white'
                            : 'text-neutral-500 dark:text-neutral-400 font-normal'
                        }`}
                      >
                        {countdown.label}
                      </span>
                    </div>
                  ) : (
                    <p className="text-[11px] font-normal text-neutral-400 dark:text-neutral-600 pt-1">
                      {hasWaiter ? 'Assistance requested' : 'Available'}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Table Checkout Drawer (Desktop Side Drawer / Mobile Sheet) */}
      <AnimatePresence>
        {selectedTable && (
          <motion.div
            key="table-drawer-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end bg-black/50 backdrop-blur-sm"
            onClick={() => setSelectedTable(null)}
          >
            <motion.div
              key={`table-drawer-${selectedTable}`}
              role="dialog"
              aria-modal="true"
              aria-label={`Table ${selectedTable} checkout`}
              initial={{ opacity: 0, x: 24, y: 20 }}
              animate={{ opacity: 1, x: 0, y: 0 }}
              exit={{ opacity: 0, x: 20, y: 16 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full lg:w-[440px] max-h-[92vh] lg:max-h-screen flex flex-col rounded-t-[24px] lg:rounded-none lg:rounded-l-[24px] bg-white dark:bg-neutral-950 border-t lg:border-t-0 lg:border-l border-neutral-200 dark:border-neutral-800 shadow-2xl pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
                <div>
                  <h3 className="text-xl font-bold tracking-tight">
                    Table {selectedTable}
                  </h3>
                  <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
                    {selectedOrders.length} active{' '}
                    {selectedOrders.length === 1 ? 'order' : 'orders'}
                    {selectedGroup && selectedGroup.customerCount > 1
                      ? ` · ${selectedGroup.customerCount} customers`
                      : ''}{' '}
                    · Total <span className="font-bold text-black dark:text-white">{formatINR(selectedTotal)}</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTable(null)}
                  aria-label="Close table panel"
                  className="spring-transition active:scale-95 h-10 w-10 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                {selectedDueInfo && (
                  <div className="rounded-[18px] bg-black text-white dark:bg-white dark:text-black p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-white text-black dark:bg-black dark:text-white text-[10px] font-bold tracking-wider">
                          PAY
                        </span>
                        <span className="text-sm font-bold">
                          {selectedDueInfo.isOverdue ? 'Overdue' : 'Payment due'}
                        </span>
                      </div>
                      <span
                        className={`text-xs tabular-nums ${
                          selectedDueInfo.isOverdue ? 'font-bold' : 'font-normal opacity-85'
                        }`}
                      >
                        Waiting {selectedDueInfo.waitingMmSs}
                      </span>
                    </div>
                    <p className="text-xs font-normal opacity-80">
                      {selectedDueInfo.chosenPayMethod
                        ? `Method chosen: ${
                            selectedDueInfo.chosenPayMethod === 'counter'
                              ? 'Pay at counter'
                              : 'Cash at table'
                          }`
                        : 'No payment method chosen by customer yet.'}
                    </p>
                  </div>
                )}

                {selectedCalls.length > 0 && (
                  <div className="rounded-[18px] border border-black dark:border-white bg-neutral-50 dark:bg-neutral-900 p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Bell className="h-4 w-4" />
                      <div>
                        <p className="text-sm font-bold">Waiter called</p>
                        <p className="text-xs font-normal text-neutral-500 tabular-nums">
                          {formatTimeShort(selectedCalls[0].createdAt)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onResolveCall(selectedCalls[0])}
                      className="min-h-[38px] px-3.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold"
                    >
                      Done
                    </button>
                  </div>
                )}

                {selectedOrders.length === 0 ? (
                  <div className="py-12 text-center space-y-2 fade-enter">
                    <p className="text-base font-bold">Table {selectedTable} is free</p>
                    <p className="text-sm font-normal text-neutral-500 dark:text-neutral-400">
                      No active orders on this table right now.
                    </p>
                    <div className="pt-3">
                      <button
                        type="button"
                        disabled={resettingSessionTableId === selectedTable}
                        onClick={() => void handleResetTableSession(selectedTable)}
                        className="spring-transition active:scale-[0.98] min-h-[40px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                      >
                        {resettingSessionTableId === selectedTable
                          ? 'Resetting session…'
                          : 'Close & reset session'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <button
                      type="button"
                      aria-expanded={showTableWiseCheckout}
                      onClick={() => setShowTableWiseCheckout((prev) => !prev)}
                      className="w-full rounded-[16px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:border-neutral-400 dark:hover:border-neutral-600 transition-colors"
                    >
                      <div>
                        <span className="text-xs font-bold text-black dark:text-white">
                          Table-wise active orders
                        </span>
                        <p className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
                          {selectedOrders.length} active {selectedOrders.length === 1 ? 'order' : 'orders'} · {formatINR(selectedTotal)}
                        </p>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 text-neutral-500 transition-transform duration-200 ${
                          showTableWiseCheckout ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {showTableWiseCheckout && (
                      <AnimatePresence mode="popLayout" initial={false}>
                        {(selectedGroup ? selectedGroup.orders : []).map((entry) => {
                          const { order, customerLabel, shortOrderId, lines, total } = entry;
                          const countdown = computeOrderCountdown(order, prepMinutes, nowMs);
                          const nextAction: { label: string; next: Order['status'] } | null =
                            order.status === 'new'
                              ? { label: 'Start preparing', next: 'preparing' }
                              : order.status === 'preparing'
                              ? { label: 'Mark ready', next: 'ready' }
                              : order.status === 'ready'
                              ? { label: 'Mark served', next: 'served' }
                              : null;

                          return (
                            <motion.div
                              key={order.id}
                              layout="position"
                              initial={{ opacity: 0, y: 8 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, scale: 0.96 }}
                              transition={{ duration: 0.2, ease: APPLE_EASE }}
                              className={`rounded-[20px] border p-4 space-y-3 spring-transition ${
                                order.status === 'new'
                                  ? 'live-glow-card'
                                  : 'border-neutral-200 dark:border-neutral-800'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-sm font-bold">{customerLabel}</span>
                                    <span className="text-xs text-neutral-400">·</span>
                                    <span className="text-xs font-normal text-neutral-600 dark:text-neutral-300 tabular-nums">
                                      Order #{shortOrderId}
                                    </span>
                                  </div>
                                  <p className="text-xs font-normal text-neutral-500 tabular-nums">
                                    {formatTimeShort(order.createdAt)} ·{' '}
                                    <span className="capitalize">
                                      {order.status === 'new' ? 'Received' : order.status}
                                    </span>
                                  </p>
                                </div>

                                <div className="text-right space-y-1">
                                  <div className="text-sm font-bold tabular-nums">
                                    {formatINR(total)}
                                  </div>
                                  {countdown.late ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black text-white dark:bg-white dark:text-black text-[11px] font-bold tabular-nums">
                                      {countdown.isLive && (
                                        <span className="h-1.5 w-1.5 rounded-full live-dot" />
                                      )}
                                      <span>{countdown.label}</span>
                                    </span>
                                  ) : (
                                    <span
                                      className={`inline-block text-xs tabular-nums ${
                                        countdown.urgent
                                          ? 'font-bold text-black dark:text-white'
                                          : 'text-neutral-500 dark:text-neutral-400 font-normal'
                                      }`}
                                    >
                                      {countdown.label}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {order.billRequested && (
                                <div className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-lg border border-black dark:border-white bg-neutral-100 dark:bg-neutral-900">
                                  <Receipt className="h-3.5 w-3.5" />
                                  <span>
                                    Bill requested ·{' '}
                                    {order.payMethod === 'counter'
                                      ? 'Pay at counter'
                                      : 'Cash at table'}
                                  </span>
                                </div>
                              )}

                              <ul className="space-y-1.5 text-xs font-normal border-t border-neutral-100 dark:border-neutral-900 pt-2.5">
                                {(() => {
                                  const inspection = inspectOrderItems(order.items, menuMap);
                                  return inspection.suspicious ? (
                                    <li className="rounded-[10px] border border-black dark:border-white px-2.5 py-1.5 mb-1 text-[11px] font-semibold">
                                      Check this order — {inspection.reasons.join(' · ')}
                                    </li>
                                  ) : null;
                                })()}
                                {lines.map((line) => (
                                  <li key={line.id} className="flex justify-between gap-2">
                                    <span>
                                      {line.qty}× {line.name}
                                    </span>
                                    <span className="tabular-nums">{formatINR(line.subtotal)}</span>
                                  </li>
                                ))}
                              </ul>

                              {order.note && (
                                <p className="text-xs font-normal text-neutral-600 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-900 rounded-xl p-2.5">
                                  Note: {order.note}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-2">
                                {nextAction && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleOrderStatus(order, nextAction.next)}
                                    className="spring-transition active:scale-[0.98] flex-1 min-h-[40px] px-3 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                                  >
                                    {nextAction.label}
                                  </button>
                                )}
                                {selectedOrders.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onPayOrders(
                                        [order],
                                        selectedTable,
                                        order.payMethod || clearPayMethod,
                                        {
                                          resolveTableCalls: false,
                                          orderLabel: `${customerLabel} #${shortOrderId}`,
                                        }
                                      )
                                    }
                                    className="spring-transition active:scale-[0.98] flex-1 min-h-[40px] px-3 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold"
                                  >
                                    Pay order · {formatINR(total)}
                                  </button>
                                )}
                              </div>
                            </motion.div>
                          );
                        })}
                      </AnimatePresence>
                    )}
                  </div>
                )}
              </div>

              {(selectedOrders.length > 0 || selectedCalls.length > 0) && (
                <div className="p-6 border-t border-neutral-200 dark:border-neutral-800 space-y-3">
                  {selectedOrders.length > 0 && (
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { id: 'counter' as const, label: 'Pay at counter' },
                          { id: 'cash' as const, label: 'Cash at table' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setClearPayMethod(opt.id)}
                          className={`spring-transition active:scale-[0.97] min-h-[42px] px-3 rounded-full border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
                            clearPayMethod === opt.id
                              ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                              : 'border-neutral-200 dark:border-neutral-800'
                          }`}
                        >
                          {clearPayMethod === opt.id && <Check className="h-3.5 w-3.5" />}
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedDueInfo ? (
                    <button
                      type="button"
                      onClick={() => {
                        const due = selectedDueInfo;
                        const method = clearPayMethod;
                        setSelectedTable(null);
                        onConfirmPaymentReceived(due, method);
                      }}
                      className="spring-transition w-full min-h-[48px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-semibold active:scale-[0.98]"
                    >
                      Payment received · {formatINR(selectedDueInfo.total)}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleClearTable}
                      className="spring-transition w-full min-h-[48px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98]"
                    >
                      {selectedOrders.length > 0
                        ? `Mark paid and clear table · ${formatINR(selectedTotal)}`
                        : 'Clear waiter call'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={resettingSessionTableId === selectedTable}
                    onClick={() => void handleResetTableSession(selectedTable)}
                    className="spring-transition active:scale-[0.98] w-full min-h-[40px] rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-50"
                  >
                    {resettingSessionTableId === selectedTable
                      ? 'Resetting session…'
                      : 'Close & reset session'}
                  </button>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
