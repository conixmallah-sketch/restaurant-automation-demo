import type { MenuItem, Order, PayMethod } from '../types';
import { assignTableCustomerLabels } from './tableGrouping';
import { computeOrderTotal, formatMmSs, toDate } from './utils';

/** Re-alert interval for unpaid Payment due tables (5 minutes). */
export const PAYMENT_DUE_REALERT_INTERVAL_MS = 5 * 60 * 1000;

/** Waiting threshold after which a Payment due table is marked Overdue (10 minutes). */
export const PAYMENT_DUE_OVERDUE_MS = 10 * 60 * 1000;

export interface PaymentDueLine {
  id: string;
  name: string;
  qty: number;
  subtotal: number;
}

export interface PaymentDueCustomerOrder {
  order: Order;
  customerLabel: string;
  shortOrderId: string;
  total: number;
}

export interface PaymentDueTable {
  tableId: string;
  orders: Order[];
  customerOrders: PaymentDueCustomerOrder[];
  signature: string;
  items: PaymentDueLine[];
  total: number;
  billRequested: boolean;
  chosenPayMethod: PayMethod;
  dueSinceMs: number;
  waitingMs: number;
  waitingMmSs: string;
  isOverdue: boolean;
}

const DUE_SINCE_STORAGE_KEY = 'tableorder_payment_due_since_v1';

interface DueSinceEntry {
  signature: string;
  dueSinceMs: number;
}

function readDueSinceStore(): Record<string, DueSinceEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DUE_SINCE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, DueSinceEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDueSinceStore(store: Record<string, DueSinceEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DUE_SINCE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota issues
  }
}

/**
 * Seeds or restores the dueSince timestamp for a table (e.g. on Undo).
 */
export function seedPaymentDueSince(tableId: string, signature: string, dueSinceMs: number): void {
  if (!tableId || !signature || !Number.isFinite(dueSinceMs)) return;
  const store = readDueSinceStore();
  store[tableId] = { signature, dueSinceMs };
  writeDueSinceStore(store);
}

/**
 * Computes all tables currently in "Payment due" state from Firestore active orders.
 * A table is Payment due ONLY when it has >= 1 order with status "served"
 * AND 0 orders with status "new", "preparing", or "ready".
 */
export function derivePaymentDueTables(
  activeOrders: Order[],
  menuMap: Map<string, MenuItem>,
  nowMs: number,
  localDueMap: Map<string, { signature: string; dueSinceMs: number }>
): PaymentDueTable[] {
  const deduped = new Map<string, Order>();
  activeOrders.forEach((order) => {
    if (!order?.id || order.status === 'paid' || !order.tableId) return;
    if (!deduped.has(order.id)) {
      deduped.set(order.id, order);
    }
  });

  const byTable = new Map<string, Order[]>();
  deduped.forEach((order) => {
    const list = byTable.get(order.tableId) || [];
    list.push(order);
    byTable.set(order.tableId, list);
  });

  const store = readDueSinceStore();
  let storeChanged = false;
  const results: PaymentDueTable[] = [];

  // Clear tables that are no longer Payment due (either paid or new cooking order arrived)
  byTable.forEach((tableOrders, tableId) => {
    const hasCooking = tableOrders.some(
      (o) => o.status === 'new' || o.status === 'preparing' || o.status === 'ready'
    );
    const servedOrders = tableOrders.filter((o) => o.status === 'served');

    if (hasCooking || servedOrders.length === 0) {
      if (localDueMap.has(tableId)) {
        localDueMap.delete(tableId);
      }
      if (store[tableId]) {
        delete store[tableId];
        storeChanged = true;
      }
      return;
    }

    servedOrders.sort((a, b) => {
      const ta = toDate(a.createdAt)?.getTime() ?? 0;
      const tb = toDate(b.createdAt)?.getTime() ?? 0;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });

    const signature = servedOrders.map((o) => o.id).join(',');
    const existingMem = localDueMap.get(tableId);
    const existingStore = store[tableId];

    let dueSinceMs: number;
    if (existingMem && existingMem.signature === signature) {
      dueSinceMs = existingMem.dueSinceMs;
    } else if (existingStore && existingStore.signature === signature) {
      dueSinceMs = existingStore.dueSinceMs;
      localDueMap.set(tableId, { signature, dueSinceMs });
    } else {
      dueSinceMs = nowMs;
      localDueMap.set(tableId, { signature, dueSinceMs });
      store[tableId] = { signature, dueSinceMs };
      storeChanged = true;
    }

    const labelsByOrderId = assignTableCustomerLabels(servedOrders);
    const lineMap = new Map<string, PaymentDueLine>();
    const customerOrders: PaymentDueCustomerOrder[] = [];
    let total = 0;
    let billRequested = false;
    let chosenPayMethod: PayMethod = '';

    servedOrders.forEach((order) => {
      const { lines, total: orderTotal } = computeOrderTotal(order.items, menuMap);
      total += orderTotal;
      customerOrders.push({
        order,
        customerLabel: labelsByOrderId.get(order.id) || 'Guest',
        shortOrderId: order.id.slice(-5).toUpperCase(),
        total: orderTotal,
      });
      if (order.billRequested) {
        billRequested = true;
      }
      if (order.payMethod === 'cash' || order.payMethod === 'counter') {
        chosenPayMethod = order.payMethod;
      }
      lines.forEach((line) => {
        const prev = lineMap.get(line.id);
        if (prev) {
          prev.qty += line.qty;
          prev.subtotal += line.subtotal;
        } else {
          lineMap.set(line.id, {
            id: line.id,
            name: line.name,
            qty: line.qty,
            subtotal: line.subtotal,
          });
        }
      });
    });

    const waitingMs = Math.max(0, nowMs - dueSinceMs);
    const waitingMmSs = formatMmSs(Math.floor(waitingMs / 1000));
    const isOverdue = waitingMs > PAYMENT_DUE_OVERDUE_MS;

    results.push({
      tableId,
      orders: servedOrders,
      customerOrders,
      signature,
      items: Array.from(lineMap.values()),
      total,
      billRequested,
      chosenPayMethod,
      dueSinceMs,
      waitingMs,
      waitingMmSs,
      isOverdue,
    });
  });

  // Clean up any tables completely absent from activeOrders (e.g. paid)
  Array.from(localDueMap.keys()).forEach((tid) => {
    if (!byTable.has(tid)) {
      localDueMap.delete(tid);
    }
  });
  Object.keys(store).forEach((tid) => {
    if (!byTable.has(tid)) {
      delete store[tid];
      storeChanged = true;
    }
  });

  if (storeChanged) {
    writeDueSinceStore(store);
  }

  results.sort((a, b) => {
    const na = Number(a.tableId);
    const nb = Number(b.tableId);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return a.tableId.localeCompare(b.tableId);
  });

  return results;
}

/**
 * Pure customer-side check for whether the customer's current table orders
 * are in Payment due state (>= 1 served unpaid order, 0 orders still cooking).
 */
export function isCustomerTablePaymentDue(orders: Order[]): boolean {
  const unpaid = orders.filter((o) => o.status !== 'paid');
  if (unpaid.length === 0) return false;
  const hasServed = unpaid.some((o) => o.status === 'served');
  const hasCooking = unpaid.some(
    (o) => o.status === 'new' || o.status === 'preparing' || o.status === 'ready'
  );
  return hasServed && !hasCooking;
}
