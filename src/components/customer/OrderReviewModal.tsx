import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Star } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { Order, RestaurantSettings } from '../../types';
import { isValidGoogleReviewUrl, sanitizeText } from '../../lib/utils';
import { AnimatedCheckmark, APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

const REVIEW_TAGS = [
  'Tasty',
  'Fast service',
  'Ambience',
  'Value for money',
  'Needs improvement',
];

export function OrderReviewModal({
  order,
  settings,
  onClose,
  onSubmitReview,
}: {
  order: Order | null;
  settings: RestaurantSettings;
  onClose: () => void;
  onSubmitReview: (
    order: Order,
    rating: number,
    tags: string[],
    comment: string
  ) => Promise<string>;
}) {
  const [stars, setStars] = useState(0);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [reviewLoading, setReviewLoading] = useState(false);
  const [thankYouCoupon, setThankYouCoupon] = useState<string | null>(null);
  const [copiedCoupon, setCopiedCoupon] = useState(false);
  const reviewLockRef = useRef(false);

  const hasValidReviewLink = isValidGoogleReviewUrl(settings.reviewLink);

  useEffect(() => {
    if (!order) return;
    setStars(0);
    setSelectedTags([]);
    setComment('');
    setThankYouCoupon(null);
    setCopiedCoupon(false);
    setReviewLoading(false);
  }, [order?.id]);

  const handleConfirmReview = async () => {
    if (!order || stars < 1 || reviewLockRef.current) return;
    reviewLockRef.current = true;
    setReviewLoading(true);
    try {
      const coupon = await onSubmitReview(
        order,
        stars,
        selectedTags,
        sanitizeText(comment, 300)
      );
      setThankYouCoupon(coupon);
    } finally {
      reviewLockRef.current = false;
      setReviewLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {order && (
        <motion.div
          key="rating-sheet-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
          onClick={onClose}
        >
          <motion.div
            key="rating-sheet-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="How was your meal?"
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <AnimatePresence mode="wait" initial={false}>
              {thankYouCoupon ? (
                <motion.div
                  key="rating-thankyou"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22, ease: APPLE_EASE }}
                  className="space-y-5 text-center py-2"
                >
                  <motion.div
                    initial={{ scale: 0.75, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={APPLE_SHEET_SPRING}
                    className="mx-auto h-12 w-12 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center"
                  >
                    <AnimatedCheckmark className="h-5 w-5" />
                  </motion.div>
                  <div>
                    <h3 className="text-xl font-semibold tracking-tight">Thank you for sharing</h3>
                    <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed">
                      {settings.offerText ||
                        'Thank you for dining with us. Enjoy a complimentary treat on your next visit.'}
                    </p>
                  </div>

                  <div className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 p-4 flex items-center justify-between gap-3">
                    <div className="text-left">
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                        One-time table coupon
                      </p>
                      <p className="text-base font-semibold tracking-wider tabular-nums">
                        {thankYouCoupon}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const clip = navigator.clipboard;
                        if (!clip?.writeText) return;
                        void clip
                          .writeText(thankYouCoupon)
                          .then(() => setCopiedCoupon(true))
                          .catch(() => {});
                      }}
                      className="spring-transition active:scale-[0.97] min-h-[40px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <AnimatePresence mode="wait" initial={false}>
                        {copiedCoupon ? (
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
                      <span>{copiedCoupon ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>

                  {hasValidReviewLink && (
                    <a
                      href={settings.reviewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="spring-transition active:scale-[0.98] w-full min-h-[46px] rounded-full border border-neutral-300 dark:border-neutral-700 text-sm font-medium inline-flex items-center justify-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-900"
                    >
                      <span>Rate us on Google</span>
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={onClose}
                    className="spring-transition active:scale-[0.98] w-full min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium"
                  >
                    Done
                  </button>
                </motion.div>
              ) : (
                <motion.div
                  key="rating-form"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.18, ease: APPLE_EASE }}
                  className="space-y-5"
                >
                  <div>
                    <h3 className="text-xl font-semibold tracking-tight">How was your meal?</h3>
                    <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Order #{order.id.slice(-5).toUpperCase()} · Table {order.tableId}
                    </p>
                  </div>

                  {/* Big 1-tap stars */}
                  <div className="flex items-center justify-between gap-2 py-1">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-label={`Rate ${value} out of 5`}
                        onClick={() => setStars(value)}
                        className={`spring-transition flex-1 min-h-[52px] rounded-[16px] border flex items-center justify-center active:scale-90 ${
                          value <= stars
                            ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black scale-[1.02]'
                            : 'border-neutral-200 dark:border-neutral-800 text-neutral-400'
                        }`}
                      >
                        <Star
                          className="h-6 w-6"
                          fill={value <= stars ? 'currentColor' : 'none'}
                        />
                      </button>
                    ))}
                  </div>

                  {/* Optional tags */}
                  <div>
                    <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                      Highlights (optional)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {REVIEW_TAGS.map((tag) => {
                        const active = selectedTags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() =>
                              setSelectedTags((prev) =>
                                prev.includes(tag)
                                  ? prev.filter((t) => t !== tag)
                                  : [...prev, tag].slice(0, 5)
                              )
                            }
                            className={`min-h-[38px] px-3.5 rounded-full text-xs font-medium border spring-transition active:scale-[0.96] ${
                              active
                                ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                                : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300'
                            }`}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                      Comment (optional)
                    </label>
                    <textarea
                      rows={3}
                      maxLength={300}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="Share a quick thought about the food or service..."
                      className="w-full rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 py-2.5 text-base focus:outline-none focus:border-black dark:focus:border-white spring-transition"
                    />
                    <p className="mt-1 text-[11px] text-neutral-400 text-right tabular-nums">
                      {comment.length}/300
                    </p>
                  </div>

                  {hasValidReviewLink && (
                    <a
                      href={settings.reviewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="spring-transition w-full min-h-[42px] rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center justify-center gap-1.5 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-900"
                    >
                      <span>Rate us on Google</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}

                  <div className="flex items-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={onClose}
                      className="flex-1 min-h-[46px] rounded-full border border-neutral-200 dark:border-neutral-800 text-sm font-medium active:scale-[0.98] spring-transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={stars < 1 || reviewLoading}
                      onClick={() => void handleConfirmReview()}
                      className="flex-1 min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] spring-transition disabled:opacity-45"
                    >
                      {reviewLoading ? 'Submitting...' : 'Submit'}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
