import React, { useEffect, useRef, useState } from 'react';
import { Clock, Minus, Plus, Utensils, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { MenuItem } from '../../types';
import { formatINR, getMenuPhotoSrc, sanitizeText } from '../../lib/utils';
import { VegMark } from '../ui/Common';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

export function DishFallbackArt({ name }: { name: string }) {
  return (
    <div className="h-full w-full bg-neutral-100 dark:bg-neutral-900 flex flex-col items-center justify-center p-4 text-neutral-400 dark:text-neutral-600 select-none">
      <div className="h-12 w-12 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center mb-2">
        <Utensils className="h-5 w-5" strokeWidth={1.5} />
      </div>
      <span className="text-[11px] font-medium tracking-tight text-center line-clamp-1 max-w-[140px]">
        {name}
      </span>
    </div>
  );
}

interface MenuCardProps {
  item: MenuItem;
  qtyInCart: number;
  staggerIndex?: number;
  isTourAddTarget?: boolean;
  onAdd: (item: MenuItem, delta: number, itemNote?: string) => void;
  onOpenDetail: (item: MenuItem) => void;
}

export const MenuCard = React.memo(function MenuCard({
  item,
  qtyInCart,
  staggerIndex = 0,
  isTourAddTarget = false,
  onAdd,
  onOpenDetail,
}: MenuCardProps) {
  const photoSrc = getMenuPhotoSrc(item);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setImgError(false);
    setImgLoaded(Boolean(imgRef.current?.complete && imgRef.current?.naturalWidth > 0));
  }, [photoSrc]);

  const showImage = Boolean(photoSrc && !imgError);
  const staggerDelay = `${Math.min(staggerIndex, 8) * 28}ms`;

  return (
    <article
      style={{ '--stagger-delay': staggerDelay } as React.CSSProperties}
      className={`card-stagger-enter card-hover group rounded-[22px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 overflow-hidden flex flex-col ${
        item.available
          ? 'hover:border-neutral-400 dark:hover:border-neutral-600'
          : 'opacity-55 grayscale'
      }`}
    >
      <button
        type="button"
        onClick={() => onOpenDetail(item)}
        className="text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white"
      >
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-neutral-100 dark:bg-neutral-900">
          {showImage ? (
            <img
              ref={imgRef}
              key={photoSrc}
              src={photoSrc}
              alt={item.name}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
              className={`h-full w-full object-cover transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03] ${
                imgLoaded ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.02]'
              }`}
            />
          ) : (
            <DishFallbackArt name={item.name} />
          )}
          {!item.available && (
            <div className="absolute inset-0 bg-white/60 dark:bg-black/60 flex items-center justify-center">
              <span className="px-3 py-1 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium">
                Sold out
              </span>
            </div>
          )}
        </div>

        <div className="p-4 pb-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <VegMark isVeg={item.isVeg} />
              <h3 className="text-base font-semibold tracking-tight truncate">
                {item.name}
              </h3>
            </div>
          </div>

          <div className="mt-1 flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
            <span>{item.category}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{item.prepTime} min</span>
            {item.bestseller && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-black dark:text-white font-medium">Bestseller</span>
              </>
            )}
          </div>

          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400 line-clamp-2 leading-relaxed">
            {item.description}
          </p>
        </div>
      </button>

      <div className="mt-auto px-4 pb-4 pt-2 flex items-center justify-between gap-3">
        <span className="text-base font-semibold tabular-nums">
          {formatINR(item.price)}
        </span>

        {!item.available ? (
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            Unavailable
          </span>
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            {qtyInCart === 0 ? (
              <motion.button
                key="add"
                type="button"
                data-tour={isTourAddTarget ? 'add-to-cart' : undefined}
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                transition={{ duration: 0.14, ease: APPLE_EASE }}
                onClick={() => onAdd(item, 1)}
                className="spring-transition min-h-[44px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-95 hover:opacity-90"
              >
                Add
              </motion.button>
            ) : (
              <motion.div
                key="stepper"
                data-tour={isTourAddTarget ? 'add-to-cart' : undefined}
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                transition={{ duration: 0.14, ease: APPLE_EASE }}
                className="inline-flex items-center rounded-full border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900"
              >
                <button
                  type="button"
                  aria-label={`Remove one ${item.name}`}
                  onClick={() => onAdd(item, -1)}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-l-full active:scale-90 spring-transition"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span
                  key={qtyInCart}
                  className="badge-pop px-2 text-sm font-semibold tabular-nums min-w-[24px] text-center"
                >
                  {qtyInCart}
                </span>
                <button
                  type="button"
                  aria-label={`Add one more ${item.name}`}
                  onClick={() => onAdd(item, 1)}
                  disabled={qtyInCart >= 20}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-r-full active:scale-90 spring-transition disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>
    </article>
  );
});

export function ItemDetailSheet({
  item,
  onClose,
  onAddToCart,
}: {
  item: MenuItem | null;
  onClose: () => void;
  onAddToCart: (item: MenuItem, qty: number, note: string) => void;
}) {
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const photoSrc = item ? getMenuPhotoSrc(item) : '';

  useEffect(() => {
    setImgError(false);
    setImgLoaded(Boolean(imgRef.current?.complete && imgRef.current?.naturalWidth > 0));
    setQty(1);
    setNote('');
  }, [item?.id, photoSrc]);

  const showImage = Boolean(photoSrc && !imgError);
  const spiceLabel = item
    ? item.spice === 'none'
      ? 'No spice'
      : `${item.spice.charAt(0).toUpperCase()}${item.spice.slice(1)} spice`
    : '';

  return (
    <AnimatePresence>
      {item && (
        <motion.div
          key="item-detail-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
          onClick={onClose}
        >
          <motion.div
            key={item.id}
            role="dialog"
            aria-modal="true"
            aria-label={item.name}
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative aspect-[4/3] w-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
              {showImage ? (
                <img
                  ref={imgRef}
                  key={photoSrc}
                  src={photoSrc}
                  alt={item.name}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onLoad={() => setImgLoaded(true)}
                  onError={() => setImgError(true)}
                  className={`h-full w-full object-cover transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                    imgLoaded ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.02]'
                  }`}
                />
              ) : (
                <DishFallbackArt name={item.name} />
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dish details"
                className="absolute top-3 right-3 h-10 w-10 rounded-full bg-white/90 dark:bg-black/80 backdrop-blur-md border border-neutral-200 dark:border-neutral-800 flex items-center justify-center active:scale-95 spring-transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <VegMark isVeg={item.isVeg} />
                    <h2 className="text-2xl font-semibold tracking-tight">{item.name}</h2>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{spiceLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Clock className="h-3.5 w-3.5" />
                      {item.prepTime} min
                    </span>
                    {item.bestseller && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-black dark:text-white font-medium">Bestseller</span>
                      </>
                    )}
                  </div>
                </div>
                <span className="text-xl font-semibold tabular-nums shrink-0">
                  {formatINR(item.price)}
                </span>
              </div>

              <p className="text-sm text-neutral-600 dark:text-neutral-300 leading-relaxed">
                {item.description}
              </p>

              <p className="text-xs text-neutral-500 dark:text-neutral-400 border-t border-neutral-100 dark:border-neutral-900 pt-3">
                Prepared fresh in our kitchen. Let us know below if you have allergies or spice preferences.
              </p>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  Optional note
                </label>
                <input
                  type="text"
                  value={note}
                  maxLength={120}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Less spicy, no onion, extra mint chutney..."
                  className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 py-2.5 text-base focus:outline-none focus:border-black dark:focus:border-white spring-transition"
                />
              </div>

              <div className="pt-2 flex items-center gap-3">
                <div className="inline-flex items-center rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-l-full active:scale-90 spring-transition"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span key={qty} className="badge-pop px-3 text-sm font-semibold tabular-nums min-w-[28px] text-center">
                    {qty}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    onClick={() => setQty((q) => Math.min(20, q + 1))}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-r-full active:scale-90 spring-transition"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!item.available}
                  onClick={() => {
                    onAddToCart(item, qty, sanitizeText(note, 120));
                    onClose();
                  }}
                  className="flex-1 min-h-[48px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] spring-transition disabled:opacity-40"
                >
                  {item.available
                    ? `Add · ${formatINR(item.price * qty)}`
                    : 'Sold out'}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
