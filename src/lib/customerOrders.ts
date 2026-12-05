import type { Order } from '../types';
import { toDate } from './utils';

export interface PartitionedCustomerOrders {
  activeOrders: Order[];
  orderHistory: Order[];
}

function getOrderTimestampMs(order: Order, fallbackMs = 0): number {
  return toDate(order.createdAt)?.getTime() ?? toDate(order.paidAt)?.getTime() ?? fallbackMs;
}

function getPaidTimestampMs(order: Order): number {
  return toDate(order.paidAt)?.getTime() ?? toDate(order.createdAt)?.getTime() ?? 0;
}

/**
 * Splits a customer's Firestore orders into:
 * - activeOrders: unpaid orders (`status !== 'paid'`) for the customer's current table, newest first.
 * - orderHistory: paid orders (`status === 'paid'`) owned by the customer, newest first.
 */
export function partitionCustomerOrders(
  orders: Order[],
  currentTableId: string,
  fallbackNowMs = 0
): PartitionedCustomerOrders {
  const deduped = new Map<string, Order>();
  for (const order of orders) {
    if (!order?.id) continue;
    deduped.set(order.id, order);
  }

  const activeOrders: Order[] = [];
  const orderHistory: Order[] = [];

  deduped.forEach((order) => {
    if (order.status === 'paid') {
      orderHistory.push(order);
    } else if (currentTableId && order.tableId === currentTableId) {
      activeOrders.push(order);
    }
  });

  activeOrders.sort((a, b) => {
    const timeDiff =
      getOrderTimestampMs(b, fallbackNowMs) - getOrderTimestampMs(a, fallbackNowMs);
    if (timeDiff !== 0) return timeDiff;
    return b.id.localeCompare(a.id);
  });

  orderHistory.sort((a, b) => {
    const createdDiff = getOrderTimestampMs(b, 0) - getOrderTimestampMs(a, 0);
    if (createdDiff !== 0) return createdDiff;
    const paidDiff = getPaidTimestampMs(b) - getPaidTimestampMs(a);
    if (paidDiff !== 0) return paidDiff;
    return b.id.localeCompare(a.id);
  });

  return { activeOrders, orderHistory };
}
