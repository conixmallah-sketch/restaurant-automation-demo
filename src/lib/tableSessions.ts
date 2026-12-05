import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../firebase';
import { logOwnerAction } from './auditLog';
import {
  isValidTableCode,
  isValidTableNumberStr,
  isValidTableSessionId,
} from './qrParams';
import { toDate } from './utils';

export const EXPIRED_TABLE_SESSION_MESSAGE =
  'This table session has expired. Please scan the QR code again.';

/** Maximum server-validated session lifetime (matches duration.value(6, 'h') in firestore.rules). */
export const TABLE_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

/** Post-payment inactivity expiry window (matches duration.value(10, 'm') in firestore.rules). */
export const POST_PAYMENT_SESSION_TIMEOUT_MS = 10 * 60 * 1000;

const SESSION_ID_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SESSION_RANDOM_LEN = 22;

export type TableSessionInvalidReason =
  | 'invalid_format'
  | 'missing'
  | 'closed'
  | 'epoch_mismatch'
  | 'table_mismatch'
  | 'code_mismatch'
  | 'uid_mismatch'
  | 'expired'
  | 'payment_inactivity_expired';

export interface TableSessionEvaluationInput {
  sessionExists: boolean;
  session: {
    sessionId?: unknown;
    tableId?: unknown;
    tableCode?: unknown;
    uid?: unknown;
    epoch?: unknown;
    status?: unknown;
    createdAtMs?: number | null;
    lastPaidAtMs?: number | null;
  } | null;
  expectedSessionId: string;
  expectedTableId: string;
  expectedTableCode: string;
  expectedUid: string;
  currentEpoch: number;
  nowMs: number;
}

export type TableSessionValidationResult =
  | {
      valid: true;
      sessionId: string;
      tableId: string;
      epoch: number;
      createdAtMs: number | null;
      lastPaidAtMs: number | null;
      expiresAtMs: number | null;
    }
  | {
      valid: false;
      reason: TableSessionInvalidReason;
      message: string;
    };

/**
 * Computes the earliest deadline at which an active session will automatically expire:
 * either 6 hours after session creation OR 10 minutes after the latest successful payment.
 */
export function computeTableSessionExpiresAtMs(params: {
  createdAtMs?: number | null;
  lastPaidAtMs?: number | null;
}): number | null {
  const createdDeadline =
    typeof params.createdAtMs === 'number' && Number.isFinite(params.createdAtMs)
      ? params.createdAtMs + TABLE_SESSION_TTL_MS
      : Infinity;
  const paymentDeadline =
    typeof params.lastPaidAtMs === 'number' && Number.isFinite(params.lastPaidAtMs)
      ? params.lastPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS
      : Infinity;
  const earliest = Math.min(createdDeadline, paymentDeadline);
  return Number.isFinite(earliest) ? earliest : null;
}

/**
 * Generates a cryptographically uniform session ID matching `^[a-zA-Z0-9_-]{20,64}$`.
 */
export function generateTableSessionId(): string {
  const len = SESSION_ID_ALPHABET.length; // 62
  const maxValid = Math.floor(0x100000000 / len) * len;
  const buf = new Uint32Array(1);
  let suffix = '';
  for (let i = 0; i < SESSION_RANDOM_LEN; i += 1) {
    let rand: number;
    do {
      crypto.getRandomValues(buf);
      rand = buf[0];
    } while (rand >= maxValid);
    suffix += SESSION_ID_ALPHABET[rand % len];
  }
  return `sess_${suffix}`;
}

/**
 * Pure server-record evaluator checking UID binding, table/QR binding,
 * monotonic table epoch, active status, 6-hour maximum visit lifetime,
 * and 10-minute post-payment inactivity expiry.
 */
export function evaluateTableSessionValidity(
  input: TableSessionEvaluationInput
): TableSessionValidationResult {
  if (
    !isValidTableSessionId(input.expectedSessionId) ||
    !isValidTableNumberStr(input.expectedTableId) ||
    !isValidTableCode(input.expectedTableCode) ||
    !input.expectedUid
  ) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  if (!input.sessionExists || !input.session) {
    return {
      valid: false,
      reason: 'missing',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  const s = input.session;
  if (String(s.sessionId || '') !== input.expectedSessionId) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  if (String(s.uid || '') !== input.expectedUid) {
    return {
      valid: false,
      reason: 'uid_mismatch',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  if (String(s.tableId || '') !== input.expectedTableId) {
    return {
      valid: false,
      reason: 'table_mismatch',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  if (String(s.tableCode || '').toLowerCase() !== input.expectedTableCode.toLowerCase()) {
    return {
      valid: false,
      reason: 'code_mismatch',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  if (s.status !== 'active') {
    return {
      valid: false,
      reason: 'closed',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  const safeEpoch =
    Number.isInteger(input.currentEpoch) && input.currentEpoch >= 1
      ? input.currentEpoch
      : 1;
  if (Number(s.epoch || 0) !== safeEpoch) {
    return {
      valid: false,
      reason: 'epoch_mismatch',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  const createdAtMs =
    typeof s.createdAtMs === 'number' && Number.isFinite(s.createdAtMs) ? s.createdAtMs : null;
  if (createdAtMs !== null && input.nowMs - createdAtMs >= TABLE_SESSION_TTL_MS) {
    return {
      valid: false,
      reason: 'expired',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  const lastPaidAtMs =
    typeof s.lastPaidAtMs === 'number' && Number.isFinite(s.lastPaidAtMs) ? s.lastPaidAtMs : null;
  if (lastPaidAtMs !== null && input.nowMs - lastPaidAtMs >= POST_PAYMENT_SESSION_TIMEOUT_MS) {
    return {
      valid: false,
      reason: 'payment_inactivity_expired',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  return {
    valid: true,
    sessionId: input.expectedSessionId,
    tableId: input.expectedTableId,
    epoch: safeEpoch,
    createdAtMs,
    lastPaidAtMs,
    expiresAtMs: computeTableSessionExpiresAtMs({ createdAtMs, lastPaidAtMs }),
  };
}

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  return (
    code === 'permission-denied' ||
    code.endsWith('/permission-denied') ||
    msg.toLowerCase().includes('permission-denied') ||
    msg.toLowerCase().includes('insufficient permissions')
  );
}

export async function readCurrentTableEpochFromServer(tableId: string): Promise<number> {
  if (!isFirebaseConfigured || !db || !isValidTableNumberStr(tableId)) {
    return 1;
  }
  const snap = await getDocFromServer(doc(db, 'tableStates', tableId));
  if (!snap.exists()) return 1;
  const epoch = Number(snap.data()?.epoch || 1);
  return Number.isInteger(epoch) && epoch >= 1 ? epoch : 1;
}

export async function createServerTableSession(params: {
  tableId: string;
  tableCode: string;
  uid: string;
}): Promise<{ sessionId: string; epoch: number }> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured.');
  }
  if (
    !isValidTableNumberStr(params.tableId) ||
    !isValidTableCode(params.tableCode) ||
    !params.uid
  ) {
    throw new Error('Invalid table parameters.');
  }

  const epoch = await readCurrentTableEpochFromServer(params.tableId);
  const sessionId = generateTableSessionId();

  await setDoc(doc(db, 'tableSessions', sessionId), {
    sessionId,
    tableId: params.tableId,
    tableCode: params.tableCode,
    uid: params.uid,
    epoch,
    status: 'active',
    createdAt: serverTimestamp(),
    closedAt: null,
    lastPaidAt: null,
  });

  return { sessionId, epoch };
}

export async function verifyActiveTableSessionFromServer(params: {
  sessionId: string;
  tableId: string;
  tableCode: string;
  uid: string;
  nowMs: number;
}): Promise<TableSessionValidationResult> {
  if (!isFirebaseConfigured || !db) {
    return {
      valid: false,
      reason: 'missing',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }
  if (
    !isValidTableSessionId(params.sessionId) ||
    !isValidTableNumberStr(params.tableId) ||
    !isValidTableCode(params.tableCode) ||
    !params.uid
  ) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: EXPIRED_TABLE_SESSION_MESSAGE,
    };
  }

  try {
    const [sessionSnap, stateSnap] = await Promise.all([
      getDocFromServer(doc(db, 'tableSessions', params.sessionId)),
      getDocFromServer(doc(db, 'tableStates', params.tableId)),
    ]);

    const currentEpoch = stateSnap.exists()
      ? Math.max(1, Number(stateSnap.data()?.epoch || 1))
      : 1;

    if (!sessionSnap.exists()) {
      return evaluateTableSessionValidity({
        sessionExists: false,
        session: null,
        expectedSessionId: params.sessionId,
        expectedTableId: params.tableId,
        expectedTableCode: params.tableCode,
        expectedUid: params.uid,
        currentEpoch,
        nowMs: params.nowMs,
      });
    }

    const data = sessionSnap.data();
    const createdAtMs =
      toDate(data.createdAt as Timestamp | null)?.getTime() ?? null;
    const lastPaidAtMs =
      toDate(data.lastPaidAt as Timestamp | null)?.getTime() ?? null;

    return evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: data.sessionId,
        tableId: data.tableId,
        tableCode: data.tableCode,
        uid: data.uid,
        epoch: data.epoch,
        status: data.status,
        createdAtMs,
        lastPaidAtMs,
      },
      expectedSessionId: params.sessionId,
      expectedTableId: params.tableId,
      expectedTableCode: params.tableCode,
      expectedUid: params.uid,
      currentEpoch,
      nowMs: params.nowMs,
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return {
        valid: false,
        reason: 'missing',
        message: EXPIRED_TABLE_SESSION_MESSAGE,
      };
    }
    throw err;
  }
}

/**
 * Starts or restarts the server-enforced 10-minute post-payment inactivity countdown
 * on active, non-expired table sessions when an order is marked paid.
 * Never revives closed, stale-epoch, or already-expired sessions, and handles
 * duplicate/delayed payment calls safely inside a per-session transaction.
 */
export async function recordPaymentActivityOnTableSessions(
  sessionIds: Iterable<string>,
  nowMs: number
): Promise<{ updatedSessionIds: string[]; firstPaidSessionIds: string[] }> {
  if (!isFirebaseConfigured || !db) {
    return { updatedSessionIds: [], firstPaidSessionIds: [] };
  }

  const uniqueIds = Array.from(
    new Set(Array.from(sessionIds).filter((sid) => isValidTableSessionId(sid)))
  );
  if (uniqueIds.length === 0) {
    return { updatedSessionIds: [], firstPaidSessionIds: [] };
  }

  const updatedSessionIds: string[] = [];
  const firstPaidSessionIds: string[] = [];

  await Promise.all(
    uniqueIds.map(async (sessionId) => {
      try {
        const result = await runTransaction(db, async (tx) => {
          const sessionRef = doc(db, 'tableSessions', sessionId);
          const sessionSnap = await tx.get(sessionRef);
          if (!sessionSnap.exists()) {
            return { updated: false, wasFirstPayment: false };
          }
          const data = sessionSnap.data();
          if (data?.status !== 'active' || data?.closedAt != null) {
            return { updated: false, wasFirstPayment: false };
          }

          const tableId = String(data.tableId || '');
          if (!isValidTableNumberStr(tableId)) {
            return { updated: false, wasFirstPayment: false };
          }

          const stateSnap = await tx.get(doc(db, 'tableStates', tableId));
          const currentEpoch = stateSnap.exists()
            ? Math.max(1, Number(stateSnap.data()?.epoch || 1))
            : 1;
          if (Number(data.epoch || 0) !== currentEpoch) {
            return { updated: false, wasFirstPayment: false };
          }

          const createdAtMs = toDate(data.createdAt as Timestamp | null)?.getTime() ?? null;
          if (createdAtMs !== null && nowMs - createdAtMs >= TABLE_SESSION_TTL_MS) {
            return { updated: false, wasFirstPayment: false };
          }

          const lastPaidAtMs = toDate(data.lastPaidAt as Timestamp | null)?.getTime() ?? null;
          if (
            lastPaidAtMs !== null &&
            nowMs - lastPaidAtMs >= POST_PAYMENT_SESSION_TIMEOUT_MS
          ) {
            return { updated: false, wasFirstPayment: false };
          }

          tx.update(sessionRef, {
            lastPaidAt: serverTimestamp(),
          });
          return { updated: true, wasFirstPayment: lastPaidAtMs === null };
        });

        if (result.updated) {
          updatedSessionIds.push(sessionId);
          if (result.wasFirstPayment) {
            firstPaidSessionIds.push(sessionId);
          }
        }
      } catch {
        // Non-blocking: order payment already committed; expired or closed sessions cannot be revived
      }
    })
  );

  return { updatedSessionIds, firstPaidSessionIds };
}

/**
 * Reverts `lastPaidAt` back to `null` only if the undone payment was the sole payment
 * recorded for that still-active session (owner accidental click within 10s undo window).
 */
export async function revertPaymentActivityOnTableSessions(
  sessionIds: Iterable<string>
): Promise<void> {
  if (!isFirebaseConfigured || !db) return;

  const uniqueIds = Array.from(
    new Set(Array.from(sessionIds).filter((sid) => isValidTableSessionId(sid)))
  );
  if (uniqueIds.length === 0) return;

  await Promise.all(
    uniqueIds.map(async (sessionId) => {
      try {
        const ref = doc(db, 'tableSessions', sessionId);
        const snap = await getDocFromServer(ref);
        if (snap.exists() && snap.data()?.status === 'active' && snap.data()?.lastPaidAt != null) {
          await updateDoc(ref, {
            lastPaidAt: null,
          });
        }
      } catch {
        // Non-blocking if session already expired or closed
      }
    })
  );
}

/**
 * Atomically increments the table's server-enforced epoch (`tableStates/{tableId}`) and marks
 * all active `tableSessions` for that table as `closed`, immediately invalidating every
 * existing customer session and old browser history URL for that table.
 */
export async function closeAndResetTableSession(
  tableId: string,
  options?: { reasonSummary?: string; silentAudit?: boolean }
): Promise<{ nextEpoch: number; closedCount: number }> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured.');
  }
  if (!isValidTableNumberStr(tableId)) {
    throw new Error('Invalid table number.');
  }

  const tableNumber = Number(tableId);
  const stateRef = doc(db, 'tableStates', tableId);

  const nextEpoch = await runTransaction(db, async (tx) => {
    const snap = await tx.get(stateRef);
    const prevEpoch = snap.exists() ? Number(snap.data()?.epoch || 1) : 1;
    const bumped = Math.max(2, (Number.isInteger(prevEpoch) && prevEpoch >= 1 ? prevEpoch : 1) + 1);
    tx.set(stateRef, {
      tableId,
      tableNumber,
      epoch: bumped,
      updatedAt: serverTimestamp(),
    });
    return bumped;
  });

  // Single-field query (no composite index needed) to mark all active sessions closed
  const sessionsSnap = await getDocsFromServer(
    query(collection(db, 'tableSessions'), where('tableId', '==', tableId))
  );
  const activeDocs = sessionsSnap.docs.filter((d) => d.data()?.status === 'active');

  for (let i = 0; i < activeDocs.length; i += 400) {
    const chunk = activeDocs.slice(i, i + 400);
    const batch = writeBatch(db);
    chunk.forEach((d) => {
      batch.update(d.ref, {
        status: 'closed',
        closedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  }

  if (!options?.silentAudit) {
    void logOwnerAction(
      'table_session_closed',
      `table_${tableId}`,
      options?.reasonSummary ||
        `Closed & reset session for Table ${tableId} (epoch ${nextEpoch}, ${activeDocs.length} session(s) closed)`
    );
  }

  return { nextEpoch, closedCount: activeDocs.length };
}

/**
 * Closes a single guest's table session (used when settling one guest's order at a shared table
 * while other diners remain active at the same table).
 */
export async function closeSingleTableSession(sessionId?: string): Promise<void> {
  if (!isFirebaseConfigured || !db || !sessionId || !isValidTableSessionId(sessionId)) {
    return;
  }
  try {
    const ref = doc(db, 'tableSessions', sessionId);
    const snap = await getDocFromServer(ref);
    if (snap.exists() && snap.data()?.status === 'active') {
      await updateDoc(ref, {
        status: 'closed',
        closedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking if session was already closed or deleted
  }
}
