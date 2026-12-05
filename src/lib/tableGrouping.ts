import type { MenuItem, Order, PayMethod } from '../types';
import { computeOrderTotal, toDate } from './utils';

export interface TableCustomerOrderView {
  order: Order;
  customerLabel: string;
  shortOrderId: string;
  lines: ReturnType<typeof computeOrderTotal>['lines'];
  total: number;
}

export interface TableCombinedItem {
  id: string;
  name: string;
  qty: number;
  subtotal: number;
}

export interface TableCombinedGroup {
  tableId: string;
  orders: TableCustomerOrderView[];
  combinedItems: TableCombinedItem[];
  orderCount: number;
  customerCount: number;
  tableTotal: number;
  servedTotal: number;
  hasNew: boolean;
  hasPreparing: boolean;
  hasReady: boolean;
  hasServed: boolean;
  hasBillRequested: boolean;
  preferredPayMethod: PayMethod;
}

export function indexToAlphaLabel(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let result = '';
  do {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

/**
 * Assigns deterministic per-table customer labels (Customer A, Customer B, ...)
 * ordered by each unique UID's earliest order on that table.
 */
export function assignTableCustomerLabels(tableOrders: Order[]): Map<string, string> {
  const sorted = [...tableOrders].sort((a, b) => {
    const ta = toDate(a.createdAt)?.getTime() ?? 0;
    const tb = toDate(b.createdAt)?.getTime() ?? 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const uidToLabel = new Map<string, string>();
  const orderIdToLabel = new Map<string, string>();
  let nextIdx = 0;

  sorted.forEach((order) => {
    const uid = order.uid?.trim();
    if (!uid) {
      orderIdToLabel.set(order.id, 'Guest');
      return;
    }
    let label = uidToLabel.get(uid);
    if (!label) {
      label = `Customer ${indexToAlphaLabel(nextIdx)}`;
      nextIdx += 1;
      uidToLabel.set(uid, label);
    }
    orderIdToLabel.set(order.id, label);
  });

  return orderIdToLabel;
}

/**
 * Groups active (unpaid) orders by table number, keeping each individual order
 * separate while calculating combined items and dynamic table totals from live menu prices.
 * Deduplicates by order.id and excludes 'paid' orders to prevent double counting.
 */
export function groupActiveOrdersByTable(
  orders: Order[],
  menuMap: Map<string, MenuItem>
): TableCombinedGroup[] {
  const dedupedById = new Map<string, Order>();
  orders.forEach((order) => {
    if (!order?.id || !order.tableId || order.status === 'paid') return;
    if (!dedupedById.has(order.id)) {
      dedupedById.set(order.id, order);
    }
  });

  const byTable = new Map<string, Order[]>();
  dedupedById.forEach((order) => {
    const list = byTable.get(order.tableId) || [];
    list.push(order);
    byTable.set(order.tableId, list);
  });

  const groups: TableCombinedGroup[] = [];

  byTable.forEach((rawTableOrders, tableId) => {
    const sortedOrders = [...rawTableOrders].sort((a, b) => {
      const ta = toDate(a.createdAt)?.getTime() ?? 0;
      const tb = toDate(b.createdAt)?.getTime() ?? 0;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });

    const labelsByOrderId = assignTableCustomerLabels(sortedOrders);
    const uniqueUids = new Set<string>();
    const combinedMap = new Map<string, TableCombinedItem>();

    let tableTotal = 0;
    let servedTotal = 0;
    let hasNew = false;
    let hasPreparing = false;
    let hasReady = false;
    let hasServed = false;
    let hasBillRequested = false;
    let preferredPayMethod: PayMethod = '';

    const orderViews: TableCustomerOrderView[] = sortedOrders.map((order) => {
      if (order.uid) uniqueUids.add(order.uid);
      const { lines, total } = computeOrderTotal(order.items, menuMap);
      tableTotal += total;
      if (order.status === 'served') servedTotal += total;
      if (order.status === 'new') hasNew = true;
      if (order.status === 'preparing') hasPreparing = true;
      if (order.status === 'ready') hasReady = true;
      if (order.status === 'served') hasServed = true;
      if (order.billRequested) hasBillRequested = true;
      if (order.payMethod === 'cash' || order.payMethod === 'counter') {
        preferredPayMethod = order.payMethod;
      }

      lines.forEach((line) => {
        const prev = combinedMap.get(line.id);
        if (prev) {
          prev.qty += line.qty;
          prev.subtotal += line.subtotal;
        } else {
          combinedMap.set(line.id, {
            id: line.id,
            name: line.name,
            qty: line.qty,
            subtotal: line.subtotal,
          });
        }
      });

      return {
        order,
        customerLabel: labelsByOrderId.get(order.id) || 'Guest',
        shortOrderId: order.id.slice(-5).toUpperCase(),
        lines,
        total,
      };
    });

    groups.push({
      tableId,
      orders: orderViews,
      combinedItems: Array.from(combinedMap.values()),
      orderCount: orderViews.length,
      customerCount: uniqueUids.size || orderViews.length,
      tableTotal: Math.round(tableTotal * 100) / 100,
      servedTotal: Math.round(servedTotal * 100) / 100,
      hasNew,
      hasPreparing,
      hasReady,
      hasServed,
      hasBillRequested,
      preferredPayMethod,
    });
  });

  groups.sort((a, b) => {
    const na = Number(a.tableId);
    const nb = Number(b.tableId);
    if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
    return a.tableId.localeCompare(b.tableId);
  });

  return groups;
}
