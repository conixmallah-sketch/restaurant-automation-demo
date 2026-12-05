import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Timestamp } from 'firebase/firestore';
import type { Order } from '../types';
import { partitionCustomerOrders } from './customerOrders';

function ts(ms: number): Timestamp {
  return {
    toDate: () => new Date(ms),
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
    isEqual: () => false,
    toJSON: () => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, type: 'timestamp' }),
    valueOf: () => String(ms),
  } as unknown as Timestamp;
}

function makeOrder(partial: Partial<Order> & { id: string }): Order {
  return {
    tableId: '5',
    uid: 'cust_123',
    items: [{ id: 'dish_1', qty: 1 }],
    note: '',
    status: 'new',
    payMethod: '',
    billRequested: false,
    couponCode: '',
    createdAt: ts(1000),
    paidAt: null,
    ...partial,
  };
}

describe('Customer Active Orders vs Order History Partitioning', () => {
  it('keeps unpaid orders for the current table in Active Orders and immediately moves paid orders to Order History', () => {
    const orders: Order[] = [
      makeOrder({ id: 'ord_new', status: 'new', createdAt: ts(3000) }),
      makeOrder({ id: 'ord_served', status: 'served', createdAt: ts(2000) }),
      makeOrder({ id: 'ord_paid', status: 'paid', payMethod: 'counter', createdAt: ts(1000), paidAt: ts(4000) }),
      makeOrder({ id: 'ord_other_table_unpaid', tableId: '9', status: 'preparing', createdAt: ts(5000) }),
    ];

    const initial = partitionCustomerOrders(orders, '5', 6000);
    assert.deepEqual(
      initial.activeOrders.map((o) => o.id),
      ['ord_new', 'ord_served']
    );
    assert.deepEqual(
      initial.orderHistory.map((o) => o.id),
      ['ord_paid']
    );

    // Mark ord_served as PAID in Firestore -> immediately leaves Active Orders and enters Order History
    const afterPayment = orders.map((o) =>
      o.id === 'ord_served' ? { ...o, status: 'paid' as const, paidAt: ts(7000) } : o
    );
    const updated = partitionCustomerOrders(afterPayment, '5', 8000);

    assert.deepEqual(
      updated.activeOrders.map((o) => o.id),
      ['ord_new']
    );
    assert.deepEqual(
      updated.orderHistory.map((o) => o.id),
      ['ord_served', 'ord_paid']
    );
  });

  it('sorts Order History newest-first even when orders share a batch paidAt timestamp or span past table visits', () => {
    const orders: Order[] = [
      makeOrder({ id: 'ord_old', tableId: '2', status: 'paid', createdAt: ts(1000), paidAt: ts(5000) }),
      makeOrder({ id: 'ord_mid', tableId: '5', status: 'paid', createdAt: ts(2000), paidAt: ts(5000) }),
      makeOrder({ id: 'ord_newest', tableId: '5', status: 'paid', createdAt: ts(3000), paidAt: ts(5000) }),
    ];

    const { activeOrders, orderHistory } = partitionCustomerOrders(orders, '5', 9000);
    assert.equal(activeOrders.length, 0);
    assert.deepEqual(
      orderHistory.map((o) => o.id),
      ['ord_newest', 'ord_mid', 'ord_old']
    );
    assert.equal(orderHistory[0].uid, 'cust_123');
    assert.equal(orderHistory[2].tableId, '2');
  });
});
