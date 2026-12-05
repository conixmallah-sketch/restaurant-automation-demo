import React, { useRef, useState } from 'react';
import { Check, Receipt, RefreshCw, Star } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { MenuItem, Order, PayMethod, RestaurantSettings } from '../../types';
import {
  computeOrderCountdown,
  computeOrderTotal,
  formatINR,
  formatTimeShort,
} from '../../lib/utils';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

const STEPS: { key: Order['status']; label: string }[] = [
  { key: 'new', label: 'Received' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready' },
  { key: 'served', label: 'Served' },
];

export function OrderTracker({
  orders,
  menuMap,
  settings,
  nowMs,
  reviewedOrderIds,
  ordersLoaded = false,
  ordersError = false,
  sessionLost = false,
  hasOrderHistory = false,
  tablePaymentDue = false,
  onRetryOrders,
  onRequestBill,
  onOpenReview,
}: {
  orders: Order[];
  menuMap: Map<string, MenuItem>;
  settings: RestaurantSettings;
  nowMs: number;
  reviewedOrderIds: Set<string>;
  ordersLoaded?: boolean;
  ordersError?: boolean;
  sessionLost?: boolean;
  hasOrderHistory?: boolean;
  tablePaymentDue?: boolean;
  onRetryOrders?: () => void;
  onRequestBill: (orderId: string, payMethod: Exclude<PayMethod, ''>) => Promise<void>;
  onOpenReview: (order: Order) => void;
}) {
  const [billOrder, setBillOrder] = useState<Order | null>(null);
  const [selectedPayMethod, setSelectedPayMethod] = useState<'counter' | 'cash'>('counter');

  const billLockRef = useRef(false);

  if (orders.length === 0) {
    if (ordersError) {
      return (
        <section
          aria-label="Live Orders"
          data-tour="live-orders-section"
          className="rounded-[20px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50/70 dark:bg-neutral-950 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
        >
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Could not load your orders right now. Please check your connection.
          </p>
          {onRetryOrders && (
            <button
              type="button"
              onClick={onRetryOrders}
              className="min-h-[36px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
          )}
        </section>
      );
    }

    if (!ordersLoaded && !sessionLost) {
      return (
        <section
          aria-label="Live Orders"
          data-tour="live-orders-section"
          className="rounded-[20px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 px-4 py-3.5 text-center"
        >
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Checking your table orders...
          </p>
        </section>
      );
    }

    return (
      <section
        aria-label="Live Orders"
        data-tour="live-orders-section"
        className="rounded-[20px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 px-4 py-3.5 text-center"
      >
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          {sessionLost
            ? 'Your browser started a new session (e.g. private browsing). Don\u2019t see your order? Please ask our staff.'
            : hasOrderHistory
            ? 'No live orders right now. View previous orders in Order History from the \u2630 menu.'
            : 'Don\u2019t see your order? Please ask our staff.'}
        </p>
      </section>
    );
  }

  const prepMinutes = settings.prepTime || 15;

  const handleConfirmBill = () => {
    if (!billOrder || billLockRef.current) return;
    const targetOrder = billOrder;
    const method = selectedPayMethod;
    billLockRef.current = true;
    setBillOrder(null);
    void onRequestBill(targetOrder.id, method)
      .catch(() => {
        // Error toast handled by parent
      })
      .finally(() => {
        billLockRef.current = false;
      });
  };

  const firstBillableOrderId =
    orders.find((o) => o.status !== 'paid' && !o.billRequested)?.id ?? null;

  return (
    <section aria-label="Live Orders" className="space-y-4">
      <div data-tour="live-orders-section" className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full live-dot" />
          <h2 className="text-lg font-semibold tracking-tight">Live Orders</h2>
        </div>
        <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
          {orders.length} {orders.length === 1 ? 'order' : 'orders'}
        </span>
      </div>

      {ordersError && (
        <div className="rounded-[18px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Live updates paused while reconnecting. Showing your saved orders.
          </p>
          {onRetryOrders && (
            <button
              type="button"
              onClick={onRetryOrders}
              className="min-h-[34px] px-3 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <AnimatePresence initial={false}>
          {orders.map((order) => {
            const { lines, total } = computeOrderTotal(order.items, menuMap);
            const countdown = computeOrderCountdown(order, prepMinutes, nowMs);

            const stepIndex =
              order.status === 'paid'
                ? 3
                : Math.max(
                    0,
                    STEPS.findIndex((s) => s.key === order.status)
                  );

            const canReview =
              (order.status === 'served' || order.status === 'paid') &&
              !reviewedOrderIds.has(order.id);

            return (
              <motion.div
                key={order.id}
                layout="position"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.24, ease: APPLE_EASE }}
                className={`card-hover rounded-[22px] border p-5 space-y-4 ${
                  order.status === 'new' || order.status === 'ready'
                    ? 'live-glow-card'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold tracking-tight tabular-nums">
                      Order #{order.id.slice(-5).toUpperCase()}
                    </span>
                    {order.hasPendingWrites ? (
                      <span className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">
                        Sending...
                      </span>
                    ) : (
                      (order.status === 'new' ||
                        order.status === 'preparing' ||
                        order.status === 'ready') && (
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-[11px] font-bold live-text">
                          <span className="h-1.5 w-1.5 rounded-full live-dot" />
                          LIVE
                        </span>
                      )
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                    <span className="text-neutral-500 dark:text-neutral-400">
                      Placed at {formatTimeShort(order.createdAt)}
                    </span>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    {countdown.late ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black text-white dark:bg-white dark:text-black text-[11px] font-bold">
                        {countdown.isLive && (
                          <span className="h-1.5 w-1.5 rounded-full live-dot" />
                        )}
                        <span>{countdown.customerLabel}</span>
                      </span>
                    ) : (
                      <span
                        className={
                          countdown.urgent
                            ? 'font-bold text-black dark:text-white'
                            : countdown.state === 'done'
                            ? 'text-neutral-500 dark:text-neutral-400 font-medium'
                            : 'text-neutral-700 dark:text-neutral-300 font-medium'
                        }
                      >
                        {countdown.customerLabel}
                      </span>
                    )}
                  </div>
                </div>

                <span className="text-base font-semibold tabular-nums shrink-0">
                  {formatINR(total)}
                </span>
              </div>

              {/* Minimal progress line */}
              <div className="pt-1">
                <div className="grid grid-cols-4 gap-1.5">
                  {STEPS.map((step, idx) => {
                    const active = idx <= stepIndex;
                    return (
                      <div key={step.key} className="space-y-1.5">
                        <div className="h-1 w-full rounded-full overflow-hidden bg-neutral-200 dark:bg-neutral-800">
                          <motion.div
                            initial={false}
                            animate={{ scaleX: active ? 1 : 0 }}
                            transition={{ duration: 0.34, ease: APPLE_EASE }}
                            style={{ transformOrigin: 'left' }}
                            className="h-full w-full rounded-full bg-black dark:bg-white"
                          />
                        </div>
                        <p
                          className={`text-[11px] font-medium transition-colors duration-200 ${
                            active
                              ? 'text-black dark:text-white'
                              : 'text-neutral-400 dark:text-neutral-600'
                          }`}
                        >
                          {step.label}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Item-wise summary */}
              <div className="border-t border-neutral-100 dark:border-neutral-900 pt-3 space-y-1.5">
                {lines.map((line) => (
                  <div
                    key={line.id}
                    className="flex items-center justify-between text-xs text-neutral-700 dark:text-neutral-300"
                  >
                    <span className="truncate pr-2">
                      {line.qty} × {line.name}
                    </span>
                    <span className="tabular-nums shrink-0">
                      {line.missing ? '—' : formatINR(line.subtotal)}
                    </span>
                  </div>
                ))}
                {order.note && (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 pt-1">
                    Note: {order.note}
                  </p>
                )}
              </div>

              {/* Bill / Payment / Rating actions */}
              <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                {order.status === 'paid' ? (
                  <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    Paid · {order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'}
                  </span>
                ) : order.billRequested ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPayMethod(order.payMethod === 'cash' ? 'cash' : 'counter');
                      setBillOrder(order);
                    }}
                    className="text-xs font-medium text-neutral-700 dark:text-neutral-300 underline underline-offset-4 min-h-[40px]"
                  >
                    Bill requested ·{' '}
                    {order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-tour={order.id === firstBillableOrderId ? 'request-bill-btn' : undefined}
                    onClick={() => {
                      setSelectedPayMethod('counter');
                      setBillOrder(order);
                    }}
                    className="spring-transition inline-flex items-center gap-2 min-h-[44px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.97]"
                  >
                    <Receipt className="h-3.5 w-3.5" />
                    <span>Request bill</span>
                  </button>
                )}

                {canReview ? (
                  <button
                    type="button"
                    onClick={() => onOpenReview(order)}
                    className="spring-transition inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-[0.97]"
                  >
                    <Star className="h-3.5 w-3.5" />
                    <span>Rate your meal</span>
                  </button>
                ) : (
                  reviewedOrderIds.has(order.id) && (
                    <span className="text-xs text-neutral-500 dark:text-neutral-400">
                      Feedback submitted
                    </span>
                  )
                )}
              </div>
            </motion.div>
          );
        })}
        </AnimatePresence>
      </div>

      <AnimatePresence initial={false}>
        {tablePaymentDue && (
          <motion.p
            key="table-payment-due-note"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: APPLE_EASE }}
            className="text-sm font-medium text-neutral-800 dark:text-neutral-200 leading-relaxed"
          >
            Our team will be with you for payment shortly.
          </motion.p>
        )}
      </AnimatePresence>

      <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
        Please do not refresh or close this page until your order reaches your table. Your order status updates here live.
      </p>

      {/* Request Bill Sheet */}
      <AnimatePresence>
        {billOrder && (
          <motion.div
            key="bill-sheet-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
            onClick={() => setBillOrder(null)}
          >
            <motion.div
              key="bill-sheet-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Request bill"
              initial={{ opacity: 0, y: 28, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
            <h3 className="text-xl font-semibold tracking-tight">Request bill</h3>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              Choose how you would like to settle Order #{billOrder.id.slice(-5).toUpperCase()}.
            </p>

            <div className="mt-4 space-y-2.5">
              {[
                {
                  id: 'counter' as const,
                  title: 'Pay at counter',
                  desc: 'Settle at the front desk when you are ready to leave.',
                },
                {
                  id: 'cash' as const,
                  title: 'Cash at table',
                  desc: 'Our server will bring the printed bill to your table.',
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSelectedPayMethod(opt.id)}
                  className={`w-full text-left rounded-[18px] border p-4 spring-transition ${
                    selectedPayMethod === opt.id
                      ? 'border-black dark:border-white bg-neutral-50 dark:bg-neutral-900'
                      : 'border-neutral-200 dark:border-neutral-800'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold">{opt.title}</span>
                    {selectedPayMethod === opt.id && <Check className="h-4 w-4" />}
                  </div>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    {opt.desc}
                  </p>
                </button>
              ))}
            </div>

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setBillOrder(null)}
                className="flex-1 min-h-[46px] rounded-full border border-neutral-200 dark:border-neutral-800 text-sm font-medium active:scale-[0.98] spring-transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBill}
                className="flex-1 min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] spring-transition"
              >
                Confirm
              </button>
            </div>
          </motion.div>
        </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
