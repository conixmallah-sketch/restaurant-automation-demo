import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  Timestamp,
  where,
  writeBatch,
  type DocumentReference,
} from 'firebase/firestore';
import { db } from '../firebase';
import { logOwnerAction } from './auditLog';
import { toLocalDateKey } from './dailyStats';

export const CLEANUP_LAST_RUN_KEY = 'tableorder_last_cleanup_date_v1';
const CLEANUP_BATCH_LIMIT = 200;
const RESOLVED_CALL_RETENTION_DAYS = 2;

let activeCleanupPromise: Promise<CleanupResult> | null = null;

export interface CleanupResult {
  skipped: boolean;
  deletedOrders: number;
  deletedCalls: number;
}

export function normalizeRetentionDays(value?: number): 7 | 15 | 30 {
  if (value === 15 || value === 30) return value;
  return 7;
}

/**
 * Runs at most once per local calendar day per device for the owner dashboard.
 * Uses single-field queries only (zero composite indexes):
 * - Paid orders with paidAt < cutoff (retentionDays), limit 200
 * - Waiter calls with createdAt < 2 days ago filtered to done === true, limit 200
 * Never deletes unpaid orders, reviews, or dailyStats.
 */
export async function runDailyCleanupIfNeeded(
  retentionDaysInput?: number
): Promise<CleanupResult> {
  if (!db || typeof window === 'undefined') {
    return { skipped: true, deletedOrders: 0, deletedCalls: 0 };
  }

  const todayKey = toLocalDateKey(new Date());
  try {
    if (window.localStorage.getItem(CLEANUP_LAST_RUN_KEY) === todayKey) {
      return { skipped: true, deletedOrders: 0, deletedCalls: 0 };
    }
  } catch {
    // Continue even if localStorage read is restricted
  }

  if (activeCleanupPromise) {
    return activeCleanupPromise;
  }

  activeCleanupPromise = (async (): Promise<CleanupResult> => {
    const retentionDays = normalizeRetentionDays(retentionDaysInput);
    const nowMs = Date.now();
    const ordersCutoff = Timestamp.fromMillis(
      nowMs - retentionDays * 24 * 60 * 60 * 1000
    );
    const callsCutoff = Timestamp.fromMillis(
      nowMs - RESOLVED_CALL_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );

    const refsToDelete: DocumentReference[] = [];
    let deletedOrders = 0;
    let deletedCalls = 0;

    // 1. Old paid orders (single-field query on paidAt)
    const oldOrdersQuery = query(
      collection(db, 'orders'),
      where('paidAt', '<', ordersCutoff),
      orderBy('paidAt', 'asc'),
      limit(CLEANUP_BATCH_LIMIT)
    );
    const oldOrdersSnap = await getDocs(oldOrdersQuery);
    oldOrdersSnap.docs.forEach((d) => {
      const data = d.data();
      // Safety guard: never delete unpaid orders
      if (data.status === 'paid' && data.paidAt) {
        refsToDelete.push(d.ref);
        refsToDelete.push(doc(db, 'kitchenOrders', d.id));
        deletedOrders += 1;
      }
    });

    // 2. Old resolved waiter calls (single-field query on createdAt; filter done === true in JS)
    const oldCallsQuery = query(
      collection(db, 'calls'),
      where('createdAt', '<', callsCutoff),
      orderBy('createdAt', 'asc'),
      limit(CLEANUP_BATCH_LIMIT)
    );
    const oldCallsSnap = await getDocs(oldCallsQuery);
    oldCallsSnap.docs.forEach((d) => {
      const data = d.data();
      if (data.done === true) {
        refsToDelete.push(d.ref);
        deletedCalls += 1;
      }
    });

    // Commit in chunks of at most 500 (max 400 here -> 1 batch)
    for (let i = 0; i < refsToDelete.length; i += 450) {
      const batch = writeBatch(db);
      refsToDelete.slice(i, i + 450).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    try {
      window.localStorage.setItem(CLEANUP_LAST_RUN_KEY, todayKey);
    } catch {
      // Ignore storage quota errors
    }

    if (deletedOrders > 0 || deletedCalls > 0) {
      void logOwnerAction(
        'cleanup_completed',
        todayKey,
        `Cleaned ${deletedOrders} expired paid order(s) and ${deletedCalls} resolved call(s)`
      );
    }

    return {
      skipped: false,
      deletedOrders,
      deletedCalls,
    };
  })()
    .catch(() => ({
      skipped: false,
      deletedOrders: 0,
      deletedCalls: 0,
    }))
    .finally(() => {
      activeCleanupPromise = null;
    });

  return activeCleanupPromise;
}
