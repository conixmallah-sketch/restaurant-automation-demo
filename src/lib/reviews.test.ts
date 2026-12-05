import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Timestamp } from 'firebase/firestore';
import type { Order, Review } from '../types';
import {
  canOrderBeRated,
  selectPostPaymentOrders,
  validateRatingSubmission,
} from './reviews';

function ts(ms: number): Timestamp {
  return {
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: 0,
    toMillis: () => ms,
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeOrder(partial: Partial<Order> & { id: string }): Order {
  return {
    tableId: '4',
    uid: 'cust_uid_1',
    sessionId: 'sess_current_visit_12345678',
    items: [{ id: 'dish_1', qty: 2 }],
    note: '',
    status: 'paid',
    payMethod: 'counter',
    billRequested: true,
    couponCode: '',
    createdAt: ts(1000),
    paidAt: ts(5000),
    ...partial,
  };
}

function makeReview(partial: Partial<Review> & { id: string }): Review {
  return {
    orderId: partial.id,
    tableId: '4',
    rating: 5,
    tags: [],
    comment: 'Great meal',
    hidden: false,
    createdAt: ts(6000),
    ...partial,
  };
}

describe('Post-Payment Meal Rating & Review Rules', () => {
  it('allows rating strictly for paid orders without an existing review', () => {
    assert.equal(canOrderBeRated(makeOrder({ id: 'o1', status: 'paid' })), true);
    assert.equal(canOrderBeRated(makeOrder({ id: 'o2', status: 'new' })), false);
    assert.equal(canOrderBeRated(makeOrder({ id: 'o3', status: 'preparing' })), false);
    assert.equal(canOrderBeRated(makeOrder({ id: 'o4', status: 'ready' })), false);
    assert.equal(canOrderBeRated(makeOrder({ id: 'o5', status: 'served' })), false);
    assert.equal(
      canOrderBeRated(
        makeOrder({ id: 'o6', status: 'paid' }),
        makeReview({ id: 'o6', rating: 4 })
      ),
      false
    );
  });

  it('rejects unpaid orders, non-owner users, invalid star counts, and duplicate submissions', () => {
    const paidOrder = makeOrder({ id: 'ord_paid', uid: 'cust_1', status: 'paid' });
    const servedOrder = makeOrder({ id: 'ord_served', uid: 'cust_1', status: 'served' });

    const unpaidRes = validateRatingSubmission({
      order: servedOrder,
      actorUid: 'cust_1',
      rating: 5,
      comment: 'Before paying',
    });
    assert.equal(unpaidRes.valid, false);
    if (!unpaidRes.valid) assert.equal(unpaidRes.reason, 'unpaid');

    const otherUserRes = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_other',
      rating: 5,
    });
    assert.equal(otherUserRes.valid, false);
    if (!otherUserRes.valid) assert.equal(otherUserRes.reason, 'unauthorized');

    const duplicateRes = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_1',
      existingReview: makeReview({ id: 'ord_paid', rating: 5 }),
      rating: 3,
    });
    assert.equal(duplicateRes.valid, false);
    if (!duplicateRes.valid) assert.equal(duplicateRes.reason, 'duplicate');

    const zeroStarRes = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_1',
      rating: 0,
    });
    assert.equal(zeroStarRes.valid, false);
    if (!zeroStarRes.valid) assert.equal(zeroStarRes.reason, 'invalid_rating');

    const sixStarRes = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_1',
      rating: 6,
    });
    assert.equal(sixStarRes.valid, false);

    const validNoComment = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_1',
      rating: 4,
      comment: '   ',
    });
    assert.deepEqual(validNoComment, {
      valid: true,
      rating: 4,
      comment: '',
    });

    const validWithComment = validateRatingSubmission({
      order: paidOrder,
      actorUid: 'cust_1',
      rating: 5,
      comment: '  Crispy paneer\u0000 and fast service!  ',
    });
    assert.deepEqual(validWithComment, {
      valid: true,
      rating: 5,
      comment: 'Crispy paneer and fast service!',
    });
  });

  it('selects only paid orders from the active/recent session or promoted live orders', () => {
    const orders: Order[] = [
      makeOrder({
        id: 'ord_old_visit',
        sessionId: 'sess_yesterday_123456789',
        status: 'paid',
        paidAt: ts(1000),
      }),
      makeOrder({
        id: 'ord_visit_1',
        sessionId: 'sess_today_123456789012',
        status: 'paid',
        paidAt: ts(4000),
      }),
      makeOrder({
        id: 'ord_promoted_paid',
        sessionId: 'sess_other_tab_12345678',
        status: 'paid',
        paidAt: ts(7000),
      }),
      makeOrder({
        id: 'ord_still_served',
        sessionId: 'sess_today_123456789012',
        status: 'served',
        paidAt: null,
      }),
    ];

    const selected = selectPostPaymentOrders({
      orderHistory: orders,
      sessionIds: ['sess_today_123456789012'],
      promotedOrderIds: new Set(['ord_promoted_paid']),
    });

    assert.deepEqual(
      selected.map((o) => o.id),
      ['ord_promoted_paid', 'ord_visit_1']
    );
  });
});
