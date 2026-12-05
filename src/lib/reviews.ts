import type { Order, Review } from '../types';
import { sanitizeText, toDate } from './utils';

export type RatingValidationResult =
  | {
      valid: true;
      rating: number;
      comment: string;
    }
  | {
      valid: false;
      reason: 'unauthenticated' | 'unauthorized' | 'unpaid' | 'duplicate' | 'invalid_rating';
      message: string;
    };

/**
 * Strictly determines whether an order is eligible to receive a rating.
 * Only successfully paid orders with no existing review can be rated.
 */
export function canOrderBeRated(
  order: Pick<Order, 'status'> | null | undefined,
  existingReview?: Pick<Review, 'id' | 'rating'> | null
): boolean {
  if (!order || order.status !== 'paid') {
    return false;
  }
  return !existingReview;
}

/**
 * Validates ownership, paid status, single-review uniqueness, star bounds (1..5),
 * and sanitizes the optional written review before persisting to Firestore.
 */
export function validateRatingSubmission(params: {
  order: Pick<Order, 'id' | 'uid' | 'status' | 'tableId'> | null | undefined;
  actorUid: string | null | undefined;
  existingReview?: Pick<Review, 'id' | 'rating'> | null;
  rating: number;
  comment?: string;
}): RatingValidationResult {
  const uid = (params.actorUid || '').trim();
  if (!uid) {
    return {
      valid: false,
      reason: 'unauthenticated',
      message: 'Please wait a moment and try submitting your rating again.',
    };
  }

  if (!params.order || params.order.uid !== uid) {
    return {
      valid: false,
      reason: 'unauthorized',
      message: 'You can only rate your own paid orders.',
    };
  }

  if (params.order.status !== 'paid') {
    return {
      valid: false,
      reason: 'unpaid',
      message: 'Ratings are available only after the order is marked Paid.',
    };
  }

  if (params.existingReview) {
    return {
      valid: false,
      reason: 'duplicate',
      message: 'You have already rated this meal.',
    };
  }

  if (!Number.isInteger(params.rating) || params.rating < 1 || params.rating > 5) {
    return {
      valid: false,
      reason: 'invalid_rating',
      message: 'Please select a star rating from 1 to 5.',
    };
  }

  return {
    valid: true,
    rating: params.rating,
    comment: sanitizeText(params.comment ?? '', 300),
  };
}

/**
 * Selects paid orders belonging to the current visit/session for the inline
 * post-payment "Rate Your Meal" section. Never includes unpaid orders.
 */
export function selectPostPaymentOrders(params: {
  orderHistory: Order[];
  sessionIds: Iterable<string>;
  promotedOrderIds?: ReadonlySet<string>;
  maxCount?: number;
}): Order[] {
  const sessionSet = new Set<string>();
  for (const sid of params.sessionIds) {
    if (sid) sessionSet.add(sid);
  }
  const promoted = params.promotedOrderIds;
  const maxCount = params.maxCount ?? 5;

  const matched = params.orderHistory.filter((order) => {
    if (order.status !== 'paid') return false;
    if (order.sessionId && sessionSet.has(order.sessionId)) return true;
    if (promoted && promoted.has(order.id)) return true;
    return false;
  });

  matched.sort((a, b) => {
    const paidA = toDate(a.paidAt)?.getTime() ?? toDate(a.createdAt)?.getTime() ?? 0;
    const paidB = toDate(b.paidAt)?.getTime() ?? toDate(b.createdAt)?.getTime() ?? 0;
    if (paidB !== paidA) return paidB - paidA;
    return b.id.localeCompare(a.id);
  });

  return matched.slice(0, maxCount);
}
