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
  | 'expired';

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
    }
  | {
      valid: false;
      reason: TableSessionInvalidReason;
      message: string;
    };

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
 * monotonic table epoch, active status, and 6-hour maximum visit lifetime.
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

  if (typeof s.createdAtMs === 'number' && Number.isFinite(s.createdAtMs)) {
    if (input.nowMs - s.createdAtMs >= TABLE_SESSION_TTL_MS) {
      return {
        valid: false,
        reason: 'expired',
        message: EXPIRED_TABLE_SESSION_MESSAGE,
      };
    }
  }

  return {
    valid: true,
    sessionId: input.expectedSessionId,
    tableId: input.expectedTableId,
    epoch: safeEpoch,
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
