import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase/firestore';
import type { MenuItem, Order } from '../types';
import { groupActiveOrdersByTable } from './tableGrouping';
import {
  buildLiveOrdersNewestFirstFeed,
  dedupeAndSortLiveOrdersNewestFirst,
} from './liveOrderSort';

function makeMenu(): Map<string, MenuItem> {
  return new Map([
    [
      'item_1',
      {
        id: 'item_1',
        name: 'Masala Chai',
        category: 'Drinks',
        price: 80,
        description: '',
        isVeg: true,
        spice: 'none',
        bestseller: false,
        prepTime: 5,
        imageUrl: '',
        available: true,
      },
    ],
  ]);
}

function makeOrder(
  overrides: Partial<Order> & { id: string; tableId: string; uid: string }
): Order {
  return {
    items: [{ id: 'item_1', qty: 1 }],
    note: '',
    status: 'new',
    payMethod: '',
    billRequested: false,
    couponCode: '',
    createdAt: Timestamp.fromMillis(1700000000000),
    paidAt: null,
    ...overrides,
  };
}

describe('Admin Live Orders Newest-First Sorting & Deduplication', () => {
  it('sorts live orders by createdAt descending so newly arrived orders appear at the top', () => {
    const older = makeOrder({
      id: 'ord_old',
      tableId: '1',
      uid: 'uid_a',
      status: 'preparing',
      createdAt: Timestamp.fromMillis(1700000010000),
    });
    const middle = makeOrder({
      id: 'ord_mid',
      tableId: '3',
      uid: 'uid_b',
      status: 'ready',
      createdAt: Timestamp.fromMillis(1700000020000),
    });
    const newest = makeOrder({
      id: 'ord_new',
      tableId: '2',
      uid: 'uid_c',
      status: 'new',
      createdAt: Timestamp.fromMillis(1700000030000),
    });

    const sorted = dedupeAndSortLiveOrdersNewestFirst([older, newest, middle]);
    assert.deepEqual(
      sorted.map((o) => o.id),
      ['ord_new', 'ord_mid', 'ord_old']
    );
  });

  it('deduplicates orders during real-time updates and excludes paid orders', () => {
    const menuMap = makeMenu();
    const ord1 = makeOrder({
      id: 'ord_1',
      tableId: '4',
      uid: 'uid_1',
      status: 'new',
      createdAt: Timestamp.fromMillis(1700000010000),
    });
    const ord1Updated = makeOrder({
      id: 'ord_1',
      tableId: '4',
      uid: 'uid_1',
      status: 'preparing',
      createdAt: Timestamp.fromMillis(1700000010000),
    });
    const ord2 = makeOrder({
      id: 'ord_2',
      tableId: '4',
      uid: 'uid_2',
      status: 'new',
      createdAt: Timestamp.fromMillis(1700000025000),
    });
    const paidOrd = makeOrder({
      id: 'ord_paid',
      tableId: '5',
      uid: 'uid_3',
      status: 'paid',
      createdAt: Timestamp.fromMillis(1700000050000),
    });

    const orders = [ord1, ord2, ord1Updated, paidOrd];
    const groups = groupActiveOrdersByTable(orders, menuMap);
    const feed = buildLiveOrdersNewestFirstFeed(orders, menuMap, groups);

    assert.equal(feed.length, 2);
    assert.deepEqual(
      feed.map((e) => e.order.id),
      ['ord_2', 'ord_1']
    );
    assert.equal(feed[0].customerLabel, 'Customer B');
    assert.equal(feed[1].customerLabel, 'Customer A');
    assert.equal(feed[1].order.status, 'preparing');
  });

  it('places an arriving order with pending null createdAt at the top using fallbackNowMs', () => {
    const existing = makeOrder({
      id: 'ord_existing',
      tableId: '1',
      uid: 'uid_a',
      createdAt: Timestamp.fromMillis(1700000010000),
    });
    const pendingNew = makeOrder({
      id: 'ord_pending',
      tableId: '7',
      uid: 'uid_b',
      createdAt: null,
    });

    const sorted = dedupeAndSortLiveOrdersNewestFirst(
      [existing, pendingNew],
      1700000090000
    );
    assert.deepEqual(
      sorted.map((o) => o.id),
      ['ord_pending', 'ord_existing']
    );
  });
});
