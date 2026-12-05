import React, { useState } from 'react';
import { Minus, Plus, ShoppingBag, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { CartEntry, MenuItem } from '../../types';
import { useRouter } from '../../lib/router';
import { formatINR } from '../../lib/utils';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

interface CartSheetProps {
  cart: CartEntry[];
  menuMap: Map<string, MenuItem>;
  tableId: string;
  orderNote: string;
  couponCode: string;
  cooldownSec: number;
  submitting: boolean;
  onChangeOrderNote: (val: string) => void;
  onChangeCouponCode: (val: string) => void;
  onUpdateQty: (itemId: string, delta: number) => void;
  onPlaceOrder: () => Promise<void>;
}

export function FloatingCartBar({
  cart,
  menuMap,
  onOpen,
}: {
  cart: CartEntry[];
  menuMap: Map<string, MenuItem>;
  onOpen: () => void;
}) {
  const totalQty = cart.reduce((sum, entry) => sum + entry.qty, 0);

  const totalAmount = cart.reduce((sum, entry) => {
    const item = menuMap.get(entry.itemId);
    return sum + (item ? item.price * entry.qty : 0);
  }, 0);

  return (
    <AnimatePresence>
      {totalQty > 0 && (
        <motion.div
          key="floating-cart-bar"
          initial={{ opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={APPLE_SHEET_SPRING}
          className="fixed inset-x-0 bottom-0 z-40 px-4 pb-safe pointer-events-none"
        >
          <div className="max-w-lg mx-auto pb-2 pointer-events-auto">
            <button
              type="button"
              data-tour="cart-bar"
              onClick={onOpen}
              className="spring-transition w-full min-h-[54px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black shadow-2xl border border-neutral-800 dark:border-neutral-200 flex items-center justify-between active:scale-[0.98]"
            >
              <div className="flex items-center gap-3">
                <ShoppingBag className="h-4 w-4" />
                <span key={totalQty} className="badge-pop text-sm font-medium tabular-nums">
                  {totalQty} {totalQty === 1 ? 'item' : 'items'}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold tabular-nums">
                  {formatINR(totalAmount)}
                </span>
                <span className="text-xs font-medium opacity-75">Review order →</span>
              </div>
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function CartModal({
  open,
  onClose,
  cart,
  menuMap,
  tableId,
  orderNote,
  couponCode,
  cooldownSec,
  submitting,
  onChangeOrderNote,
  onChangeCouponCode,
  onUpdateQty,
  onPlaceOrder,
}: CartSheetProps & { open: boolean; onClose: () => void }) {
  const { navigate } = useRouter();
  const [noteFocused, setNoteFocused] = useState(false);

  const totalItems = cart.reduce((sum, c) => sum + c.qty, 0);
  const totalAmount = cart.reduce((sum, entry) => {
    const item = menuMap.get(entry.itemId);
    return sum + (item ? item.price * entry.qty : 0);
  }, 0);

  const hasUnavailable = cart.some((entry) => {
    const item = menuMap.get(entry.itemId);
    return !item || !item.available;
  });

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cart-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
          onClick={() => {
            if (!submitting) onClose();
          }}
        >
          <motion.div
            key="cart-modal-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Your order"
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 22, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-neutral-100 dark:border-neutral-900 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold tracking-tight">Your order</h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Table {tableId} · {totalItems} {totalItems === 1 ? 'item' : 'items'}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                aria-label="Close cart"
                className="h-10 w-10 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center active:scale-95 spring-transition disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
              {cart.length === 0 ? (
                <p className="py-10 text-center text-sm text-neutral-500 fade-enter">
                  Your cart is empty.
                </p>
              ) : (
                <>
                  <div className="divide-y divide-neutral-100 dark:divide-neutral-900">
                    <AnimatePresence initial={false}>
                      {cart.map((entry) => {
                        const item = menuMap.get(entry.itemId);
                        if (!item) return null;
                        return (
                          <motion.div
                            key={entry.itemId}
                            layout="position"
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, x: -14, transition: { duration: 0.16, ease: APPLE_EASE } }}
                            transition={{ duration: 0.2, ease: APPLE_EASE }}
                            className="py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium truncate">
                                {item.name}
                              </p>
                              <p className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
                                {formatINR(item.price)} each
                                {!item.available ? ' · Sold out' : ''}
                              </p>
                              {entry.itemNote && (
                                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
                                  Note: {entry.itemNote}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center gap-3 shrink-0">
                              <div className="inline-flex items-center rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900">
                                <button
                                  type="button"
                                  aria-label={`Decrease ${item.name}`}
                                  onClick={() => onUpdateQty(entry.itemId, -1)}
                                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-l-full active:scale-90 spring-transition"
                                >
                                  <Minus className="h-3.5 w-3.5" />
                                </button>
                                <span
                                  key={entry.qty}
                                  className="badge-pop px-2 text-sm font-semibold tabular-nums min-w-[22px] text-center"
                                >
                                  {entry.qty}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Increase ${item.name}`}
                                  disabled={entry.qty >= 20}
                                  onClick={() => onUpdateQty(entry.itemId, 1)}
                                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-r-full active:scale-90 spring-transition disabled:opacity-40"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              <span className="text-sm font-semibold tabular-nums w-16 text-right">
                                {formatINR(item.price * entry.qty)}
                              </span>
                            </div>
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>
                  </div>

                  <div className="space-y-3 pt-2 border-t border-neutral-100 dark:border-neutral-900">
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        Kitchen note (optional)
                      </label>
                      <textarea
                        rows={2}
                        maxLength={300}
                        value={orderNote}
                        onFocus={() => setNoteFocused(true)}
                        onBlur={() => setNoteFocused(false)}
                        onChange={(e) => onChangeOrderNote(e.target.value)}
                        placeholder="Allergies, spice level, or serving order..."
                        className={`w-full rounded-[14px] border bg-neutral-50 dark:bg-neutral-900 px-3.5 py-2.5 text-base focus:outline-none spring-transition ${
                          noteFocused
                            ? 'border-black dark:border-white'
                            : 'border-neutral-200 dark:border-neutral-800'
                        }`}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                        Coupon code (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={32}
                        value={couponCode}
                        onChange={(e) => onChangeCouponCode(e.target.value.toUpperCase())}
                        placeholder="e.g. TO-7K4M2P"
                        className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 py-2 text-base uppercase tracking-wider focus:outline-none focus:border-black dark:focus:border-white spring-transition"
                      />
                    </div>
                  </div>

                  <div className="rounded-[18px] bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                      <span>Items subtotal</span>
                      <span className="tabular-nums">{formatINR(totalAmount)}</span>
                    </div>
                    <div className="flex items-center justify-between text-sm font-semibold pt-1 border-t border-neutral-200 dark:border-neutral-800">
                      <span>Estimated bill</span>
                      <span className="tabular-nums">{formatINR(totalAmount)}</span>
                    </div>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Pay later at the table or counter. No online payment required.
                    </p>
                  </div>
                </>
              )}
            </div>

            {cart.length > 0 && (
              <div className="px-6 py-4 border-t border-neutral-100 dark:border-neutral-900">
                {hasUnavailable && (
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                    Remove sold-out items before placing your order.
                  </p>
                )}
                <button
                  type="button"
                  data-tour="checkout-button"
                  disabled={submitting || cooldownSec > 0 || hasUnavailable || cart.length > 30}
                  onClick={() => void onPlaceOrder()}
                  className="spring-transition w-full min-h-[50px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] disabled:opacity-45"
                >
                  {submitting
                    ? 'Sending to kitchen...'
                    : cooldownSec > 0
                    ? `Please wait ${cooldownSec}s before ordering again`
                    : `Place order · ${formatINR(totalAmount)}`}
                </button>
                <p className="mt-2.5 text-center text-[11px] text-neutral-500 dark:text-neutral-400">
                  By ordering you agree to our{' '}
                  <a
                    href="/privacy"
                    onClick={(e) => {
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                        e.preventDefault();
                        onClose();
                        navigate('/privacy');
                      }
                    }}
                    className="underline underline-offset-2 hover:text-black dark:hover:text-white transition-colors"
                  >
                    Privacy Policy
                  </a>
                </p>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
