import React from 'react';
import { ArrowLeft, Clock, RefreshCw, Star } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { MenuItem, Order } from '../../types';
import { computeOrderTotal, formatDateTimeShort, formatINR } from '../../lib/utils';
import { APPLE_EASE } from '../ui/MotionPrimitives';

function formatOrderStatusLabel(status: Order['status']): string {
  switch (status) {
    case 'paid':
      return 'Paid';
    case 'served':
      return 'Served';
    case 'ready':
      return 'Ready';
    case 'preparing':
      return 'Preparing';
    case 'new':
    default:
      return 'Received';
  }
}

export function CustomerOrderHistory({
  orders,
  menuMap,
  reviewedOrderIds,
  ordersLoaded,
  ordersError = false,
  onRetryOrders,
  onOpenReview,
  onBack,
}: {
  orders: Order[];
  menuMap: Map<string, MenuItem>;
  reviewedOrderIds: Set<string>;
  ordersLoaded: boolean;
  ordersError?: boolean;
  onRetryOrders?: () => void;
  onOpenReview: (order: Order) => void;
  onBack: () => void;
}) {
  return (
    <motion.section
      aria-label="Order History"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: APPLE_EASE }}
      className="space-y-6"
    >
      {/* Screen Header */}
      <div
        data-tour="order-history-panel"
        className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 dark:border-neutral-800 pb-4"
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="spring-transition active:scale-95 min-h-[40px] px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Menu</span>
          </button>

          <div>
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
              <h2 className="text-xl font-semibold tracking-tight">Order History</h2>
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Completed and paid orders from your table session, newest first.
            </p>
          </div>
        </div>

        <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
          {orders.length} {orders.length === 1 ? 'order' : 'orders'}
        </span>
      </div>

      {ordersError && (
        <div className="rounded-[20px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50/70 dark:bg-neutral-950 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Could not refresh your order history right now. Please check your connection.
          </p>
          {onRetryOrders && (
            <button
              type="button"
              onClick={onRetryOrders}
              className="spring-transition min-h-[36px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {!ordersLoaded && orders.length === 0 ? (
        <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 p-10 text-center">
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Loading your order history...
          </p>
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 p-10 text-center space-y-4">
          <div className="mx-auto h-11 w-11 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black flex items-center justify-center">
            <Clock className="h-4 w-4 text-neutral-500 dark:text-neutral-400" strokeWidth={1.75} />
          </div>
          <div className="space-y-1">
            <p className="text-base font-medium">No past orders yet</p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Once an order is marked paid, it moves out of Live Orders and stays saved here.
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="spring-transition active:scale-[0.98] min-h-[42px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium"
          >
            Browse Menu
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <AnimatePresence initial={false}>
            {orders.map((order) => {
              const { lines, total } = computeOrderTotal(order.items, menuMap);
              const hasReviewed = reviewedOrderIds.has(order.id);
              const orderDateLabel = formatDateTimeShort(order.createdAt || order.paidAt);
              const statusLabel = formatOrderStatusLabel(order.status);

              return (
                <motion.article
                  key={order.id}
                  layout="position"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.24, ease: APPLE_EASE }}
                  className="card-hover rounded-[22px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-950 p-5 space-y-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold tracking-tight tabular-nums">
                          Order #{order.id.slice(-5).toUpperCase()}
                        </span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                          {statusLabel}
                        </span>
                        <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                          Table {order.tableId}
                        </span>
                      </div>

                      <p className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                        {orderDateLabel}
                        {order.payMethod
                          ? ` · ${order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'}`
                          : ''}
                      </p>
                    </div>

                    <span className="text-base font-semibold tabular-nums shrink-0">
                      {formatINR(total)}
                    </span>
                  </div>

                  {/* Itemized summary with quantities */}
                  <div className="border-t border-neutral-200/80 dark:border-neutral-800/80 pt-3 space-y-1.5">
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

                  <div className="border-t border-neutral-200/80 dark:border-neutral-800/80 pt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                      Total paid:{' '}
                      <span className="font-semibold text-black dark:text-white">
                        {formatINR(total)}
                      </span>
                    </div>

                    {!hasReviewed ? (
                      <button
                        type="button"
                        onClick={() => onOpenReview(order)}
                        className="spring-transition inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-[0.97]"
                      >
                        <Star className="h-3.5 w-3.5" />
                        <span>Rate your meal</span>
                      </button>
                    ) : (
                      <span className="text-xs text-neutral-500 dark:text-neutral-400">
                        Feedback submitted
                      </span>
                    )}
                  </div>
                </motion.article>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </motion.section>
  );
}
