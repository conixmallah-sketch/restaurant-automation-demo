import type { MenuItem, Order } from '../types';
import type { TableCombinedGroup } from './tableGrouping';
import { computeOrderTotal, toDate } from './utils';

export interface LiveOrderEntry {
  order: Order;
  customerLabel: string;
  shortOrderId: string;
  lines: ReturnType<typeof computeOrderTotal>['lines'];
  total: number;
  createdAtMs: number;
}

export function getOrderCreatedAtMs(order: Order, fallbackNowMs = 0): number {
  return toDate(order.createdAt)?.getTime() ?? fallbackNowMs;
}

/**
 * Deduplicates active (unpaid) orders by document ID and sorts them strictly
 * by `createdAt` timestamp descending (newest first).
 */
export function dedupeAndSortLiveOrdersNewestFirst(
  orders: Order[],
  fallbackNowMs = 0
): Order[] {
  const deduped = new Map<string, Order>();

  for (const order of orders) {
    if (!order?.id || order.status === 'paid') continue;
    deduped.set(order.id, order);
  }

  return Array.from(deduped.values()).sort((a, b) => {
    const timeA = getOrderCreatedAtMs(a, fallbackNowMs);
    const timeB = getOrderCreatedAtMs(b, fallbackNowMs);
    if (timeB !== timeA) return timeB - timeA;
    return b.id.localeCompare(a.id);
  });
}

/**
 * Builds enriched view entries for the Admin Live Orders feed, sorted newest-first
 * by `createdAt` descending while preserving per-table Customer A/B labels.
 */
export function buildLiveOrdersNewestFirstFeed(
  orders: Order[],
  menuMap: Map<string, MenuItem>,
  tableGroups: TableCombinedGroup[],
  fallbackNowMs = 0
): LiveOrderEntry[] {
  const customerLabelByOrderId = new Map<string, string>();
  for (const group of tableGroups) {
    for (const entry of group.orders) {
      customerLabelByOrderId.set(entry.order.id, entry.customerLabel);
    }
  }

  const sorted = dedupeAndSortLiveOrdersNewestFirst(orders, fallbackNowMs);

  return sorted.map((order) => {
    const { lines, total } = computeOrderTotal(order.items, menuMap);
    return {
      order,
      customerLabel: customerLabelByOrderId.get(order.id) || 'Guest',
      shortOrderId: order.id.slice(-5).toUpperCase(),
      lines,
      total,
      createdAtMs: getOrderCreatedAtMs(order, fallbackNowMs),
    };
  });
}
