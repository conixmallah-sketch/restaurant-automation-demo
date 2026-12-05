import {
  collection,
  doc,
  getDocs,
  increment,
  orderBy,
  query,
  serverTimestamp,
  where,
  type FieldValue,
  type Timestamp,
  type WriteBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { computeOrderTotal } from './utils';
import type { DailyStats, MenuItem, Order, PayMethod } from '../types';

export interface DailyStatsDelta {
  ordersCount: number;
  totalSales: number;
  cashTotal: number;
  counterTotal: number;
  itemCounts: Record<string, number>;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Formats a Date as YYYY-MM-DD in the local (restaurant) timezone.
 */
export function toLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Shifts a local Date by N calendar days and returns its YYYY-MM-DD key.
 */
export function addDaysToDateKey(baseDate: Date, offsetDays: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  d.setDate(d.getDate() + offsetDays);
  return toLocalDateKey(d);
}

/**
 * Computes exact sales & item quantity deltas from orders and live menu prices.
 */
export function computeDailyStatsDelta(
  entries: { order: Order; payMethod: Exclude<PayMethod, ''> }[],
  menuMap: Map<string, MenuItem>
): DailyStatsDelta {
  let totalSales = 0;
  let cashTotal = 0;
  let counterTotal = 0;
  const itemCounts: Record<string, number> = {};

  entries.forEach(({ order, payMethod }) => {
    const { lines, total } = computeOrderTotal(order.items, menuMap);
    totalSales += total;
    if (payMethod === 'counter') {
      counterTotal += total;
    } else {
      cashTotal += total;
    }
    lines.forEach((line) => {
      if (line.missing || !line.name || line.qty <= 0) return;
      itemCounts[line.name] = (itemCounts[line.name] || 0) + line.qty;
    });
  });

  return {
    ordersCount: entries.length,
    totalSales: roundMoney(totalSales),
    cashTotal: roundMoney(cashTotal),
    counterTotal: roundMoney(counterTotal),
    itemCounts,
  };
}

/**
 * Applies an atomic FieldValue.increment update (or decrement on Undo) to dailyStats/{YYYY-MM-DD}
 * inside an existing Firestore WriteBatch.
 */
export function applyDailyStatsIncrement(
  batch: WriteBatch,
  dateKey: string,
  delta: DailyStatsDelta,
  sign: 1 | -1
): void {
  if (!db || delta.ordersCount <= 0) return;

  const itemCountsPayload: Record<string, FieldValue> = {};
  Object.entries(delta.itemCounts).forEach(([itemName, qty]) => {
    if (qty > 0) {
      itemCountsPayload[itemName] = increment(sign * qty);
    }
  });

  const statsRef = doc(db, 'dailyStats', dateKey);
  batch.set(
    statsRef,
    {
      date: dateKey,
      ordersCount: increment(sign * delta.ordersCount),
      totalSales: increment(sign * delta.totalSales),
      cashTotal: increment(sign * delta.cashTotal),
      counterTotal: increment(sign * delta.counterTotal),
      itemCounts: itemCountsPayload,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/**
 * Queries permanent dailyStats documents for an inclusive local YYYY-MM-DD range.
 * Uses a single-field query on `date` (zero composite indexes).
 */
export async function fetchDailyStatsRange(
  fromKey: string,
  toKey: string
): Promise<DailyStats[]> {
  if (!db || !fromKey || !toKey || fromKey > toKey) return [];
  const q = query(
    collection(db, 'dailyStats'),
    where('date', '>=', fromKey),
    where('date', '<=', toKey),
    orderBy('date', 'asc')
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => {
    const data = d.data();
    const rawCounts =
      data.itemCounts && typeof data.itemCounts === 'object'
        ? (data.itemCounts as Record<string, unknown>)
        : {};
    const itemCounts: Record<string, number> = {};
    Object.entries(rawCounts).forEach(([k, v]) => {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) {
        itemCounts[k] = n;
      }
    });
    return {
      date: String(data.date || d.id),
      ordersCount: Math.max(0, Number(data.ordersCount || 0)),
      totalSales: Math.max(0, Number(data.totalSales || 0)),
      cashTotal: Math.max(0, Number(data.cashTotal || 0)),
      counterTotal: Math.max(0, Number(data.counterTotal || 0)),
      itemCounts,
      updatedAt: (data.updatedAt as Timestamp | null) ?? null,
    };
  });
}
