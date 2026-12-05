import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase/firestore';
import type { MenuItem, Order } from '../types';
import { assignTableCustomerLabels, groupActiveOrdersByTable } from './tableGrouping';
import { derivePaymentDueTables, isCustomerTablePaymentDue } from './paymentDue';

function makeMenu(): Map<string, MenuItem> {
  const items: MenuItem[] = [
    {
      id: 'item_paneer',
      name: 'Paneer Tikka',
      category: 'Starters',
      price: 280,
      description: '',
      isVeg: true,
      spice: 'medium',
      bestseller: true,
      prepTime: 15,
      imageUrl: '',
      available: true,
    },
    {
      id: 'item_naan',
      name: 'Butter Naan',
      category: 'Breads',
      price: 60,
      description: '',
      isVeg: true,
      spice: 'none',
      bestseller: false,
      prepTime: 10,
      imageUrl: '',
      available: true,
    },
    {
      id: 'item_lassi',
      name: 'Mango Lassi',
      category: 'Drinks',
      price: 120,
      description: '',
      isVeg: true,
      spice: 'none',
      bestseller: false,
      prepTime: 5,
      imageUrl: '',
      available: true,
    },
  ];
  return new Map(items.map((m) => [m.id, m]));
}

function makeOrder(
  overrides: Partial<Order> & { id: string; tableId: string; uid: string }
): Order {
  return {
    items: [{ id: 'item_paneer', qty: 1 }],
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

describe('Multi-Customer Same-Table Grouping & Payment Due Logic', () => {
  it('assigns deterministic Customer A / Customer B labels per unique UID on the same table', () => {
    const orders: Order[] = [
      makeOrder({
        id: 'ord_1',
        tableId: '4',
        uid: 'uid_cust_alpha',
        createdAt: Timestamp.fromMillis(1000),
      }),
      makeOrder({
        id: 'ord_2',
        tableId: '4',
        uid: 'uid_cust_beta',
        createdAt: Timestamp.fromMillis(2000),
      }),
      makeOrder({
        id: 'ord_3',
        tableId: '4',
        uid: 'uid_cust_alpha',
        createdAt: Timestamp.fromMillis(3000),
      }),
    ];

    const labels = assignTableCustomerLabels(orders);
    assert.equal(labels.get('ord_1'), 'Customer A');
    assert.equal(labels.get('ord_2'), 'Customer B');
    assert.equal(labels.get('ord_3'), 'Customer A');
  });

  it('keeps separate customer orders distinct while combining table items and dynamic menu totals', () => {
    const menuMap = makeMenu();
    const orders: Order[] = [
      makeOrder({
        id: 'ord_a1',
        tableId: '1',
        uid: 'uid_A',
        items: [
          { id: 'item_paneer', qty: 1 }, // 280
          { id: 'item_naan', qty: 2 },   // 120
        ],
        status: 'preparing',
        createdAt: Timestamp.fromMillis(1000),
      }),
      makeOrder({
        id: 'ord_b1',
        tableId: '1',
        uid: 'uid_B',
        items: [
          { id: 'item_naan', qty: 1 },   // 60
          { id: 'item_lassi', qty: 2 },  // 240
        ],
        status: 'served',
        billRequested: true,
        payMethod: 'cash',
        createdAt: Timestamp.fromMillis(2000),
      }),
      // Duplicate snapshot entry must never double-count
      makeOrder({
        id: 'ord_b1',
        tableId: '1',
        uid: 'uid_B',
        items: [{ id: 'item_naan', qty: 1 }],
        status: 'served',
        createdAt: Timestamp.fromMillis(2000),
      }),
      // Paid order on same table must be excluded from active table totals
      makeOrder({
        id: 'ord_c_paid',
        tableId: '1',
        uid: 'uid_C',
        items: [{ id: 'item_paneer', qty: 3 }],
        status: 'paid',
        payMethod: 'counter',
        createdAt: Timestamp.fromMillis(500),
      }),
    ];

    const groups = groupActiveOrdersByTable(orders, menuMap);
    assert.equal(groups.length, 1);

    const table1 = groups[0];
    assert.equal(table1.tableId, '1');
    assert.equal(table1.orderCount, 2);
    assert.equal(table1.customerCount, 2);
    assert.equal(table1.tableTotal, 700); // 400 + 300
    assert.equal(table1.servedTotal, 300);
    assert.equal(table1.hasPreparing, true);
    assert.equal(table1.hasServed, true);
    assert.equal(table1.hasBillRequested, true);
    assert.equal(table1.preferredPayMethod, 'cash');

    assert.equal(table1.orders[0].customerLabel, 'Customer A');
    assert.equal(table1.orders[0].total, 400);
    assert.equal(table1.orders[1].customerLabel, 'Customer B');
    assert.equal(table1.orders[1].total, 300);

    const naanCombined = table1.combinedItems.find((i) => i.id === 'item_naan');
    assert.equal(naanCombined?.qty, 3);
    assert.equal(naanCombined?.subtotal, 180);
  });

  it('triggers Payment Due only when all unpaid table orders are served and reflects partial customer settlement', () => {
    const menuMap = makeMenu();
    const localDueMap = new Map<string, { signature: string; dueSinceMs: number }>();
    const nowMs = 1700000500000;

    // Customer A preparing, Customer B served -> NOT Payment due yet
    const mixedOrders: Order[] = [
      makeOrder({
        id: 'ord_a',
        tableId: '2',
        uid: 'uid_A',
        items: [{ id: 'item_paneer', qty: 1 }],
        status: 'preparing',
        createdAt: Timestamp.fromMillis(1000),
      }),
      makeOrder({
        id: 'ord_b',
        tableId: '2',
        uid: 'uid_B',
        items: [{ id: 'item_lassi', qty: 1 }],
        status: 'served',
        billRequested: true,
        payMethod: 'counter',
        createdAt: Timestamp.fromMillis(2000),
      }),
    ];

    assert.equal(derivePaymentDueTables(mixedOrders, menuMap, nowMs, localDueMap).length, 0);
    assert.equal(isCustomerTablePaymentDue(mixedOrders), false);

    // Once Customer A's order is also served -> Table 2 becomes Payment due with both customer orders listed separately
    const allServed = mixedOrders.map((o) => ({ ...o, status: 'served' as const }));
    const dueTables = derivePaymentDueTables(allServed, menuMap, nowMs, localDueMap);
    assert.equal(dueTables.length, 1);
    assert.equal(dueTables[0].total, 400); // 280 + 120
    assert.equal(dueTables[0].customerOrders.length, 2);
    assert.equal(dueTables[0].customerOrders[0].customerLabel, 'Customer A');
    assert.equal(dueTables[0].customerOrders[0].total, 280);
    assert.equal(dueTables[0].customerOrders[1].customerLabel, 'Customer B');
    assert.equal(dueTables[0].customerOrders[1].total, 120);

    // After Customer A pays individually, Customer B remains active & Payment due with only ₹120
    const afterPartialPay = allServed.map((o) =>
      o.id === 'ord_a' ? { ...o, status: 'paid' as const, payMethod: 'counter' as const } : o
    );
    const remainingDue = derivePaymentDueTables(afterPartialPay, menuMap, nowMs + 5000, localDueMap);
    assert.equal(remainingDue.length, 1);
    assert.equal(remainingDue[0].total, 120);
    assert.equal(remainingDue[0].customerOrders.length, 1);
    assert.equal(remainingDue[0].customerOrders[0].order.id, 'ord_b');
  });
});
