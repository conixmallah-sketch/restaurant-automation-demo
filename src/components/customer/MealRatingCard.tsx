import React, { useState } from 'react';
import { Check, Copy, Star } from 'lucide-react';
import type { Order, Review } from '../../types';
import { formatDateTimeShort, formatINR } from '../../lib/utils';

interface MealRatingCardProps {
  order: Order;
  review?: Review;
  rewardCoupon?: string;
  reviewsLoaded?: boolean;
  variant?: 'standalone' | 'embedded';
  totalAmount?: number;
  onSubmitReview: (order: Order, rating: number, comment: string) => Promise<void>;
}

export function MealRatingCard({
  order,
  review,
  rewardCoupon,
  reviewsLoaded = true,
  variant = 'embedded',
  totalAmount,
  onSubmitReview,
}: MealRatingCardProps) {
  const [selectedStars, setSelectedStars] = useState(0);
  const [hoverStars, setHoverStars] = useState(0);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCoupon, setCopiedCoupon] = useState(false);

  // Strictly enforce post-payment visibility
  if (order.status !== 'paid') {
    return null;
  }

  const displayCoupon = rewardCoupon || review?.couponCode || '';
  const activeStars = hoverStars || selectedStars;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || review || selectedStars < 1) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onSubmitReview(order, selectedStars, comment);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Could not save your rating right now. Please try again.';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const renderContent = () => {
    if (!reviewsLoaded && !review) {
      return (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Loading meal rating...
        </p>
      );
    }

    if (review) {
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold tracking-tight text-black dark:text-white">
              You Rated This Meal
            </span>
            <div
              className="inline-flex items-center gap-1 text-black dark:text-white"
              aria-label={`Rated ${review.rating} out of 5 stars`}
            >
              {[1, 2, 3, 4, 5].map((value) => (
                <Star
                  key={value}
                  className={`h-4 w-4 ${
                    value <= review.rating
                      ? 'text-black dark:text-white'
                      : 'text-neutral-300 dark:text-neutral-700'
                  }`}
                  fill={value <= review.rating ? 'currentColor' : 'none'}
                  strokeWidth={1.75}
                />
              ))}
            </div>
          </div>

          {review.comment && (
            <p className="rounded-[14px] border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-black/40 px-3 py-2 text-xs text-neutral-700 dark:text-neutral-300 leading-relaxed break-words">
              {review.comment}
            </p>
          )}

          {displayCoupon && (
            <div className="flex items-center justify-between gap-2 rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black/40 px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Thank-you coupon
                </p>
                <p className="text-xs font-semibold tracking-wider tabular-nums">
                  {displayCoupon}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const clip = navigator.clipboard;
                  if (!clip?.writeText) return;
                  void clip
                    .writeText(displayCoupon)
                    .then(() => setCopiedCoupon(true))
                    .catch(() => {});
                }}
                className="min-h-[32px] px-2.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-[11px] font-medium inline-flex items-center gap-1 hover:bg-neutral-100 dark:hover:bg-neutral-900 transition-colors"
              >
                {copiedCoupon ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedCoupon ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          )}
        </div>
      );
    }

    return (
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-tight text-black dark:text-white">
            Rate Your Meal
          </span>
          {selectedStars > 0 && (
            <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums">
              {selectedStars} / 5
            </span>
          )}
        </div>

        {/* 5 Selectable Stars */}
        <div
          role="radiogroup"
          aria-label={`Rate Order #${order.id.slice(-5).toUpperCase()}`}
          className="grid grid-cols-5 gap-1.5"
          onMouseLeave={() => setHoverStars(0)}
        >
          {[1, 2, 3, 4, 5].map((value) => {
            const filled = value <= activeStars;
            const selected = value === selectedStars;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`Rate ${value} out of 5 stars`}
                disabled={submitting}
                onMouseEnter={() => setHoverStars(value)}
                onClick={() => {
                  setSelectedStars(value);
                  setErrorMsg(null);
                }}
                className={`min-h-[40px] rounded-[12px] border flex items-center justify-center transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-95 disabled:opacity-50 ${
                  filled
                    ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black text-neutral-400 hover:border-neutral-400 dark:hover:border-neutral-600'
                }`}
              >
                <Star
                  className="h-4 w-4"
                  fill={filled ? 'currentColor' : 'none'}
                  strokeWidth={1.75}
                />
              </button>
            );
          })}
        </div>

        {/* Optional Written Review */}
        <div>
          <label htmlFor={`review-note-${order.id}`} className="sr-only">
            Optional written review
          </label>
          <textarea
            id={`review-note-${order.id}`}
            rows={2}
            maxLength={300}
            value={comment}
            disabled={submitting}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Write a quick review (optional)..."
            className="w-full rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black px-3 py-2 text-sm text-black dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-black dark:focus:border-white transition-colors resize-none"
          />
        </div>

        {errorMsg && (
          <p className="text-[11px] text-neutral-600 dark:text-neutral-400">{errorMsg}</p>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-neutral-400 tabular-nums">
            {comment.length > 0 ? `${comment.length}/300` : 'Optional feedback'}
          </span>
          <button
            type="submit"
            disabled={selectedStars < 1 || submitting}
            className="min-h-[38px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:opacity-90 active:scale-[0.97] disabled:opacity-40 disabled:pointer-events-none"
          >
            {submitting ? 'Submitting...' : 'Submit Rating'}
          </button>
        </div>
      </form>
    );
  };

  if (variant === 'embedded') {
    return (
      <div className="rounded-[16px] border border-neutral-200/90 dark:border-neutral-800 bg-white/80 dark:bg-black/40 p-3.5">
        {renderContent()}
      </div>
    );
  }

  return (
    <article className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950 p-5 space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold tracking-tight tabular-nums">
              Order #{order.id.slice(-5).toUpperCase()}
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-black text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
              Paid
            </span>
          </div>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
            Table {order.tableId}
            {(order.paidAt || order.createdAt) &&
              ` · ${formatDateTimeShort(order.paidAt || order.createdAt)}`}
          </p>
        </div>
        {typeof totalAmount === 'number' && (
          <span className="text-sm font-semibold tabular-nums shrink-0">
            {formatINR(totalAmount)}
          </span>
        )}
      </div>

      {renderContent()}
    </article>
  );
}
