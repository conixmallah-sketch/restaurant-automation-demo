import React, { useEffect, useRef, useState } from 'react';
import { Banknote, Check, ChevronDown, Clock, Receipt, RotateCcw, Store, Volume2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PaymentDueTable } from '../../lib/paymentDue';
import { computeOrderTotal, formatINR, formatTimeShort } from '../../lib/utils';
import type { MenuItem, Order, PayMethod } from '../../types';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

export function PaymentDueAlertStack({
  tables,
  pulsingTableIds,
  soundUnlocked,
  onUnlockSound,
  onLater,
  onPaymentReceived,
}: {
  tables: PaymentDueTable[];
  pulsingTableIds: Set<string>;
  soundUnlocked: boolean;
  onUnlockSound: () => void;
  onLater: (tableId: string) => void;
  onPaymentReceived: (table: PaymentDueTable, payMethod: Exclude<PayMethod, ''>) => void;
}) {
  const [selectedMethods, setSelectedMethods] = useState<Record<string, Exclude<PayMethod, ''>>>({});

  return (
    <aside
      aria-label="Payment due alerts"
      className="fixed inset-x-0 bottom-0 md:inset-x-auto md:top-5 md:right-5 md:bottom-auto md:w-[400px] z-[45] p-3 md:p-0 pointer-events-none no-print"
    >
      <div className="max-h-[72vh] md:max-h-[calc(100vh-2.5rem)] overflow-y-auto space-y-2.5 pb-safe">
        <AnimatePresence initial={false}>
          {tables.length > 0 && !soundUnlocked && (
            <motion.div
              key="payment-sound-prompt"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2, ease: APPLE_EASE }}
              className="pointer-events-auto rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-white/95 dark:bg-neutral-950/95 backdrop-blur-xl px-4 py-2.5 flex items-center justify-between gap-2 shadow-lg"
            >
              <span className="text-xs text-neutral-600 dark:text-neutral-400">
                Enable sound for payment alerts
              </span>
              <button
                type="button"
                onClick={onUnlockSound}
                className="spring-transition active:scale-95 min-h-[36px] px-3 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>Enable</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="popLayout" initial={false}>
          {tables.map((table) => {
            const isPulsing = pulsingTableIds.has(table.tableId);
            const defaultMethod: Exclude<PayMethod, ''> =
              table.chosenPayMethod === 'cash' ? 'cash' : 'counter';
            const activeMethod = selectedMethods[table.tableId] ?? defaultMethod;

            return (
              <motion.div
                key={table.tableId}
                layout="position"
                initial={{ opacity: 0, y: 16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94, y: -8 }}
                transition={APPLE_SHEET_SPRING}
                role="alertdialog"
                aria-label={`Table ${table.tableId} - Payment due`}
                className={`pointer-events-auto spring-transition rounded-[24px] border bg-white dark:bg-neutral-950 text-black dark:text-white p-5 shadow-2xl space-y-4 ${
                  isPulsing
                    ? 'border-black dark:border-white ring-2 ring-black dark:ring-white scale-[1.01]'
                    : 'border-neutral-200 dark:border-neutral-800'
                }`}
              >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold tracking-tight">
                      Table {table.tableId} <span className="font-normal text-neutral-500 dark:text-neutral-400">· Payment due</span>
                    </h3>
                    {table.isOverdue && (
                      <span className="px-2 py-0.5 rounded bg-black text-white dark:bg-white dark:text-black text-[11px] font-bold">
                        Overdue
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        table.isOverdue
                          ? 'font-bold text-black dark:text-white'
                          : 'text-neutral-500 dark:text-neutral-400 font-normal'
                      }`}
                    >
                      <Clock className="h-3 w-3 shrink-0" />
                      <span>
                        {table.isOverdue
                          ? `Overdue · ${table.waitingMmSs}`
                          : `Waiting ${table.waitingMmSs}`}
                      </span>
                    </span>
                    {table.billRequested && (
                      <>
                        <span className="text-neutral-300 dark:text-neutral-700">·</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-black dark:text-white">
                          <Receipt className="h-3 w-3 shrink-0" />
                          <span>
                            Bill requested
                            {table.chosenPayMethod
                              ? ` · ${
                                  table.chosenPayMethod === 'counter'
                                    ? 'Pay at counter'
                                    : 'Cash at table'
                                }`
                              : ''}
                          </span>
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <span className="text-lg font-semibold tracking-tight tabular-nums shrink-0">
                  {formatINR(table.total)}
                </span>
              </div>

              {table.customerOrders.length > 1 && (
                <div className="rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 px-3 py-2 space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    Separate orders ({table.customerOrders.length})
                  </p>
                  {table.customerOrders.map((co) => (
                    <div
                      key={co.order.id}
                      className="flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <span className="truncate text-neutral-700 dark:text-neutral-300">
                        <span className="font-semibold text-black dark:text-white">
                          {co.customerLabel}
                        </span>{' '}
                        · #{co.shortOrderId}
                      </span>
                      <span className="font-semibold shrink-0">{formatINR(co.total)}</span>
                    </div>
                  ))}
                </div>
              )}

              <ul className="max-h-36 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-900 border-t border-b border-neutral-100 dark:border-neutral-900 text-xs">
                {table.items.map((item) => (
                  <li key={item.id} className="py-2 flex items-center justify-between gap-2">
                    <span className="truncate text-neutral-700 dark:text-neutral-300">
                      <span className="font-semibold text-black dark:text-white tabular-nums">
                        {item.qty}×
                      </span>{' '}
                      {item.name}
                    </span>
                    <span className="tabular-nums text-neutral-500 dark:text-neutral-400 shrink-0">
                      {formatINR(item.subtotal)}
                    </span>
                  </li>
                ))}
              </ul>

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
                    onClick={() =>
                      setSelectedMethods((prev) => ({ ...prev, [table.tableId]: opt.id }))
                    }
                    className={`min-h-[38px] px-3 rounded-full border text-xs font-medium inline-flex items-center justify-center gap-1.5 spring-transition ${
                      activeMethod === opt.id
                        ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                        : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300'
                    }`}
                  >
                    {activeMethod === opt.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onLater(table.tableId)}
                  className="spring-transition flex-1 min-h-[44px] rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
                >
                  Later
                </button>
                <button
                  type="button"
                  onClick={() => onPaymentReceived(table, activeMethod)}
                  className="spring-transition flex-[1.5] min-h-[44px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold active:scale-[0.98]"
                >
                  Payment received
                </button>
              </div>
            </motion.div>
          );
        })}
        </AnimatePresence>
      </div>
    </aside>
  );
}

export function PaymentConfirmModal({
  table,
  onClose,
  onConfirm,
}: {
  table: PaymentDueTable | null;
  onClose: () => void;
  onConfirm: (table: PaymentDueTable, payMethod: Exclude<PayMethod, ''>) => void;
}) {
  const [chosenMethod, setChosenMethod] = useState<Exclude<PayMethod, ''>>('counter');
  const [showTableWiseOrders, setShowTableWiseOrders] = useState(false);
  const lockRef = useRef(false);

  useEffect(() => {
    if (!table) {
      setChosenMethod('counter');
      setShowTableWiseOrders(false);
      return;
    }
    setChosenMethod(table.chosenPayMethod === 'cash' ? 'cash' : 'counter');
    setShowTableWiseOrders(table.customerOrders.length > 1);
  }, [table]);

  const handleConfirm = () => {
    if (!table || lockRef.current) return;
    lockRef.current = true;
    try {
      onConfirm(table, chosenMethod);
      onClose();
    } finally {
      lockRef.current = false;
    }
  };

  return (
    <AnimatePresence>
      {table && (
        <motion.div
          key="payment-confirm-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4 no-print"
          onClick={onClose}
        >
          <motion.div
            key={`payment-confirm-${table.tableId}`}
            role="dialog"
            aria-modal="true"
            aria-label={`Confirm payment for Table ${table.tableId}`}
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl space-y-5 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-xl font-bold tracking-tight">
              Confirm payment · Table {table.tableId}
            </h3>
            <p className="mt-1 text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
              {table.orders.length} served {table.orders.length === 1 ? 'order' : 'orders'} · Total{' '}
              <span className="font-bold text-black dark:text-white">
                {formatINR(table.total)}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment confirmation"
            className="h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-[16px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 overflow-hidden">
          <button
            type="button"
            aria-expanded={showTableWiseOrders}
            onClick={() => setShowTableWiseOrders((prev) => !prev)}
            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-neutral-100/70 dark:hover:bg-neutral-800/50 transition-colors"
          >
            <div>
              <span className="text-xs font-bold text-black dark:text-white">
                Table-wise active orders
              </span>
              <p className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
                Table {table.tableId} · {table.customerOrders.length}{' '}
                {table.customerOrders.length === 1 ? 'order' : 'orders'} · {formatINR(table.total)}
              </p>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-neutral-500 shrink-0 transition-transform duration-200 ${
                showTableWiseOrders ? 'rotate-180' : ''
              }`}
            />
          </button>

          {showTableWiseOrders && (
            <div className="px-3.5 pb-3 pt-2 border-t border-neutral-200 dark:border-neutral-800 space-y-2">
              {table.customerOrders.map((co) => {
                const itemCount = co.order.items.reduce((s, item) => s + Math.max(0, item.qty || 0), 0);
                return (
                  <div
                    key={co.order.id}
                    className="flex items-start justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-black dark:text-white">
                        {co.customerLabel}
                      </span>{' '}
                      <span className="font-normal text-neutral-500 dark:text-neutral-400">
                        · #{co.shortOrderId}
                      </span>
                      <p className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">
                        {itemCount} {itemCount === 1 ? 'item' : 'items'} · {formatTimeShort(co.order.createdAt)}
                      </p>
                    </div>
                    <span className="font-bold shrink-0">{formatINR(co.total)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-xs font-bold text-neutral-700 dark:text-neutral-300">
            {table.chosenPayMethod
              ? 'Customer selected payment method (change if needed):'
              : 'Select how payment was received:'}
          </p>

          <div className="grid grid-cols-2 gap-2.5">
            {(
              [
                { id: 'counter' as const, label: 'Pay at counter', sub: 'Front desk', icon: Store },
                { id: 'cash' as const, label: 'Cash at table', sub: 'At table', icon: Banknote },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const selected = chosenMethod === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setChosenMethod(opt.id)}
                  className={`spring-transition min-h-[64px] rounded-[18px] border p-3.5 text-left flex flex-col justify-between active:scale-[0.98] ${
                    selected
                      ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                      : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-400 dark:hover:border-neutral-600'
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <Icon className="h-4 w-4" />
                    {selected && <Check className="h-4 w-4" />}
                  </div>
                  <div className="mt-2">
                    <p className="text-sm font-semibold">{opt.label}</p>
                    <p
                      className={`text-[11px] ${
                        selected
                          ? 'text-neutral-300 dark:text-neutral-700'
                          : 'text-neutral-500 dark:text-neutral-400'
                      }`}
                    >
                      {opt.sub}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="spring-transition active:scale-[0.98] flex-1 min-h-[46px] rounded-full border border-neutral-200 dark:border-neutral-800 text-sm font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="spring-transition flex-[1.4] min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-semibold active:scale-[0.98]"
          >
            Payment received · {formatINR(table.total)}
          </button>
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function UnpaidServedListModal({
  open,
  servedOrders,
  paymentDueMap,
  menuMap,
  onClose,
  onPaymentReceived,
}: {
  open: boolean;
  servedOrders: Order[];
  paymentDueMap: Map<string, PaymentDueTable>;
  menuMap: Map<string, MenuItem>;
  onClose: () => void;
  onPaymentReceived: (table: PaymentDueTable) => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="unpaid-list-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4 no-print"
          onClick={onClose}
        >
          <motion.div
            key="unpaid-list-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Unpaid served orders"
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-lg max-h-[85vh] flex flex-col rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold tracking-tight">Unpaid served orders</h3>
            <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
              {servedOrders.length} served {servedOrders.length === 1 ? 'order' : 'orders'} awaiting payment
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close unpaid served orders"
            className="h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {servedOrders.length === 0 ? (
            <div className="py-10 text-center space-y-1">
              <p className="text-sm font-bold">No unpaid served orders</p>
              <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
                Every served order has been settled.
              </p>
            </div>
          ) : (
            servedOrders.map((order) => {
              const { lines, total } = computeOrderTotal(order.items, menuMap);
              const dueTable = paymentDueMap.get(order.tableId);
              return (
                <div
                  key={order.id}
                  className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold">Table {order.tableId}</span>
                        <span className="text-xs font-normal text-neutral-500 tabular-nums">
                          #{order.id.slice(-5).toUpperCase()}
                        </span>
                        {dueTable ? (
                          <span className="text-[11px] font-bold text-black dark:text-white">
                            · {dueTable.isOverdue ? 'Overdue' : 'Payment due'} ({dueTable.waitingMmSs})
                          </span>
                        ) : (
                          <span className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">
                            · Other items still cooking
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                        {formatTimeShort(order.createdAt)}
                        {order.payMethod
                          ? ` · ${
                              order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'
                            }`
                          : ''}{' '}
                        · {lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}
                      </p>
                    </div>
                    <span className="text-sm font-bold tabular-nums shrink-0">
                      {formatINR(total)}
                    </span>
                  </div>

                  {dueTable && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onPaymentReceived(dueTable);
                        }}
                        className="min-h-[38px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium"
                      >
                        Payment received
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function PaymentUndoSnackbar({
  tableId,
  orderLabel,
  payMethod,
  secondsLeft,
  undoBusy,
  onUndo,
  onDismiss,
}: {
  tableId: string;
  orderLabel?: string;
  payMethod: Exclude<PayMethod, ''>;
  secondsLeft: number;
  undoBusy: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <motion.div
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, y: 18, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 14, scale: 0.97 }}
      transition={APPLE_SHEET_SPRING}
      className="fixed inset-x-0 bottom-[74px] md:bottom-6 z-[85] flex justify-center px-4 pointer-events-none no-print"
    >
      <div className="pointer-events-auto max-w-[calc(100vw-2rem)] sm:max-w-md w-full sm:w-auto rounded-full bg-black text-white dark:bg-white dark:text-black px-4 py-2.5 shadow-2xl border border-neutral-800 dark:border-neutral-200 flex items-center justify-between gap-3">
        <span className="text-xs sm:text-sm font-medium truncate">
          Table {tableId}
          {orderLabel ? ` · ${orderLabel}` : ''} marked paid (
          {payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'})
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={undoBusy}
            onClick={onUndo}
            className="spring-transition min-h-[34px] px-3 rounded-full bg-white text-black dark:bg-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 tabular-nums active:scale-95 disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{undoBusy ? 'Undoing...' : `Undo (${secondsLeft}s)`}</span>
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss undo notification"
            className="p-1 opacity-70 hover:opacity-100 spring-transition active:scale-90"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </motion.div>
  );
}
