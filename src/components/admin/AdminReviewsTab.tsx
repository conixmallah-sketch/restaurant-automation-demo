import React, { useMemo } from 'react';
import { doc, updateDoc, writeBatch } from 'firebase/firestore';
import { Eye, EyeOff, Star, Trash2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import { logOwnerAction } from '../../lib/auditLog';
import { formatDateTimeShort } from '../../lib/utils';
import type { Review } from '../../types';
import { useToast } from '../ui/Common';
import { APPLE_EASE } from '../ui/MotionPrimitives';

export function AdminReviewsTab({ reviews }: { reviews: Review[] }) {
  const { showToast } = useToast();

  const stats = useMemo(() => {
    const visible = reviews.filter((r) => !r.hidden);
    const total = reviews.length;
    const avg = total
      ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / total) * 10) / 10
      : 0;
    return { total, visibleCount: visible.length, avg };
  }, [reviews]);

  const handleToggleHidden = async (review: Review) => {
    try {
      await updateDoc(doc(db, 'reviews', review.id), {
        hidden: !review.hidden,
      });
      void logOwnerAction(
        'review_visibility_changed',
        review.id,
        `Marked review for Table ${review.tableId} ${review.hidden ? 'visible' : 'hidden'}`
      );
      showToast(review.hidden ? 'Review is now visible to guests.' : 'Review hidden from guests.');
    } catch (err) {
      showToast('Could not update review visibility.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `reviews/${review.id}`);
      } catch {
        // Logged
      }
    }
  };

  const handleDelete = async (reviewId: string) => {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'reviews', reviewId));
      batch.delete(doc(db, 'reviewRewards', reviewId));
      await batch.commit();
      void logOwnerAction('review_deleted', reviewId, `Deleted review ${reviewId}`);
      showToast('Review deleted.');
    } catch (err) {
      showToast('Could not delete review.');
      try {
        handleFirestoreError(err, OperationType.DELETE, `reviews/${reviewId}`);
      } catch {
        // Logged
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Guest reviews</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {stats.total} total · {stats.visibleCount} public · Average{' '}
            {stats.total > 0 ? `${stats.avg} / 5` : '—'}
          </p>
        </div>
      </div>

      {reviews.length === 0 ? (
        <div className="fade-enter rounded-[24px] border border-neutral-200 dark:border-neutral-800 p-12 text-center">
          <p className="text-sm font-normal text-neutral-500 dark:text-neutral-400">
            No guest reviews submitted yet.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {reviews.map((rev, idx) => (
            <article
              key={rev.id}
              style={{ '--stagger-delay': `${Math.min(idx, 8) * 28}ms` } as React.CSSProperties}
              className={`card-stagger-enter card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-5 space-y-3 ${
                rev.hidden ? 'opacity-55' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm">
                    <span className="font-normal">Guest, </span>
                    <strong className="font-bold">Table {rev.tableId}</strong>
                    {rev.hidden ? <span className="font-normal text-neutral-500"> · Hidden</span> : ''}
                  </p>
                  <p className="text-[11px] font-normal text-neutral-500 tabular-nums">
                    {formatDateTimeShort(rev.createdAt)}
                    {rev.couponCode ? ` · Coupon ${rev.couponCode}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {[1, 2, 3, 4, 5].map((s) => (
                    <Star
                      key={s}
                      className="h-3.5 w-3.5"
                      fill={s <= rev.rating ? 'currentColor' : 'none'}
                    />
                  ))}
                </div>
              </div>

              {rev.comment && (
                <p className="text-sm font-normal text-neutral-700 dark:text-neutral-300 leading-relaxed">
                  {rev.comment}
                </p>
              )}

              {rev.tags.length > 0 && (
                <p className="text-xs font-normal text-neutral-500">{rev.tags.join(' · ')}</p>
              )}

              <div className="pt-2 border-t border-neutral-100 dark:border-neutral-900 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleToggleHidden(rev)}
                  className="spring-transition min-h-[38px] px-3.5 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span
                      key={rev.hidden ? 'show' : 'hide'}
                      initial={{ opacity: 0, scale: 0.85 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.85 }}
                      transition={{ duration: 0.14, ease: APPLE_EASE }}
                      className="inline-flex items-center gap-1.5"
                    >
                      {rev.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      <span>{rev.hidden ? 'Unhide' : 'Hide'}</span>
                    </motion.span>
                  </AnimatePresence>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(rev.id)}
                  aria-label="Delete review"
                  className="spring-transition h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
