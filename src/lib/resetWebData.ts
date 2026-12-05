import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  doc,
  documentId,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../firebase';
import {
  buildResetScopeSummary,
  canAuthorizeResetExecution,
  describeResetScope,
  isExactResetConfirmation,
  RESET_CONFIRMATION_SENTENCE,
  type ResetScopeDescriptor,
  type ResetScopeOptions,
} from './resetWebDataPolicy';
import { sanitizeText } from './utils';

export {
  buildResetScopeSummary,
  canAuthorizeResetExecution,
  describeResetScope,
  isExactResetConfirmation,
  RESET_CONFIRMATION_SENTENCE,
  type ResetScopeDescriptor,
  type ResetScopeOptions,
};

const PAGE_SIZE = 200;
const WRITE_BATCH_LIMIT = 400;

export interface ResetProgressUpdate {
  stepLabel: string;
  completedTargets: number;
  totalTargets: number;
  affectedRecords: number;
}

export interface ResetStepFailure {
  target: string;
  error: string;
}

export interface ResetExecutionResult {
  succeeded: boolean;
  auditRecorded: boolean;
  deletedCounts: Record<string, number>;
  zeroedStatsCount: number;
  failedSteps: ResetStepFailure[];
  scopeSummary: string;
}

export interface BackupExportResult {
  filename: string;
  recordCount: number;
  collections: string[];
}

let activeResetPromise: Promise<ResetExecutionResult> | null = null;

/**
 * Verifies against Firestore server that the currently authenticated Firebase user
 * holds `role === 'owner'` in `/staff/{uid}` (never trusting client state alone).
 */
export async function verifyServerOwnerRole(user: User | null): Promise<boolean> {
  if (!isFirebaseConfigured || !db || !user || user.isAnonymous || !user.uid) {
    return false;
  }
  try {
    const snap = await getDocFromServer(doc(db, 'staff', user.uid));
    return snap.exists() && snap.data()?.role === 'owner';
  } catch {
    return false;
  }
}

/**
 * Re-authenticates the currently signed-in owner using their current email/password credential.
 * The password is used strictly in-memory for the credential check and never stored or logged.
 */
export async function reauthenticateOwnerWithPassword(password: string): Promise<void> {
  if (!isFirebaseConfigured || !auth?.currentUser) {
    throw new Error('You must be signed in as the owner to continue.');
  }
  const currentUser = auth.currentUser;
  if (currentUser.isAnonymous || !currentUser.email) {
    throw new Error('Owner email/password authentication is required.');
  }
  if (!password) {
    throw new Error('Enter your current Firebase password.');
  }

  const isOwner = await verifyServerOwnerRole(currentUser);
  if (!isOwner) {
    throw new Error('Owner authorization could not be verified from Firestore.');
  }

  const credential = EmailAuthProvider.credential(currentUser.email, password);
  await reauthenticateWithCredential(currentUser, credential);
}

async function fetchCollectionPaginated(
  collectionName: string
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  if (!db) return [];
  const allDocs: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (true) {
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, collectionName),
          orderBy(documentId()),
          startAfter(cursor),
          limit(PAGE_SIZE)
        )
      : query(collection(db, collectionName), orderBy(documentId()), limit(PAGE_SIZE));

    const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(q);
    if (snap.empty) break;

    allDocs.push(...snap.docs);
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.docs.length < PAGE_SIZE) break;
  }

  return allDocs;
}

function serializeFirestoreValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (Array.isArray(val)) {
    return val.map(serializeFirestoreValue);
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    Object.entries(val as Record<string, unknown>).forEach(([k, v]) => {
      out[k] = serializeFirestoreValue(v);
    });
    return out;
  }
  return val;
}

/**
 * Exports a JSON backup of operational data (and any explicitly selected optional collections)
 * directly from Firestore before performing a reset.
 */
export async function exportOperationalBackupJson(
  options: ResetScopeOptions
): Promise<BackupExportResult> {
  if (!isFirebaseConfigured || !db || !auth?.currentUser) {
    throw new Error('Firebase is not ready.');
  }
  const isOwner = await verifyServerOwnerRole(auth.currentUser);
  if (!isOwner) {
    throw new Error('Only the verified owner account can export operational backups.');
  }

  const descriptors = describeResetScope(options);
  const collectionNames = descriptors.flatMap((d) => d.collectionNames);
  const backupData: Record<string, Record<string, unknown>[]> = {};
  let recordCount = 0;

  for (const name of collectionNames) {
    const docs = await fetchCollectionPaginated(name);
    backupData[name] = docs.map((d) => ({
      id: d.id,
      ...(serializeFirestoreValue(d.data()) as Record<string, unknown>),
    }));
    recordCount += docs.length;
  }

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `tableorder-backup-${stamp}.json`;
  const payload = {
    exportedAt: now.toISOString(),
    exportedByUid: auth.currentUser.uid,
    collections: collectionNames,
    recordCount,
    data: backupData,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  return { filename, recordCount, collections: collectionNames };
}

async function deleteCollectionPaginated(
  collectionName: string
): Promise<number> {
  if (!db) return 0;
  let deleted = 0;
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (true) {
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, collectionName),
          orderBy(documentId()),
          startAfter(cursor),
          limit(PAGE_SIZE)
        )
      : query(collection(db, collectionName), orderBy(documentId()), limit(PAGE_SIZE));

    const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(q);
    if (snap.empty) break;

    cursor = snap.docs[snap.docs.length - 1];
    const refs: DocumentReference[] = snap.docs.map((d) => d.ref);

    for (let i = 0; i < refs.length; i += WRITE_BATCH_LIMIT) {
      const chunk = refs.slice(i, i + WRITE_BATCH_LIMIT);
      const batch = writeBatch(db);
      chunk.forEach((ref) => batch.delete(ref));
      await batch.commit();
      deleted += chunk.length;
    }

    if (snap.docs.length < PAGE_SIZE) break;
  }

  return deleted;
}

async function deleteTableMappingsAndCodesAtomic(): Promise<{
  mappingsDeleted: number;
  codesDeleted: number;
}> {
  if (!db) return { mappingsDeleted: 0, codesDeleted: 0 };
  let mappingsDeleted = 0;
  let codesDeleted = 0;

  // 1. Delete tableMappings paired atomically with their tableCodes doc in the same batch
  let mappingCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  while (true) {
    const q: Query<DocumentData> = mappingCursor
      ? query(
          collection(db, 'tableMappings'),
          orderBy(documentId()),
          startAfter(mappingCursor),
          limit(150)
        )
      : query(collection(db, 'tableMappings'), orderBy(documentId()), limit(150));

    const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(q);
    if (snap.empty) break;

    mappingCursor = snap.docs[snap.docs.length - 1];
    const batch = writeBatch(db);
    let batchCodes = 0;

    snap.docs.forEach((d) => {
      batch.delete(d.ref);
      const code = String(d.data()?.code || '').toLowerCase();
      if (/^[a-z0-9]{7}$/.test(code)) {
        batch.delete(doc(db, 'tableCodes', code));
        batchCodes += 1;
      }
    });

    await batch.commit();
    mappingsDeleted += snap.docs.length;
    codesDeleted += batchCodes;

    if (snap.docs.length < 150) break;
  }

  // 2. Clean up any remaining orphaned tableCodes documents
  const orphanCodesDeleted = await deleteCollectionPaginated('tableCodes');
  codesDeleted += orphanCodesDeleted;

  return { mappingsDeleted, codesDeleted };
}

async function resetDailyStatsCounters(): Promise<number> {
  if (!db) return 0;
  let updated = 0;
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  while (true) {
    const q: Query<DocumentData> = cursor
      ? query(
          collection(db, 'dailyStats'),
          orderBy(documentId()),
          startAfter(cursor),
          limit(PAGE_SIZE)
        )
      : query(collection(db, 'dailyStats'), orderBy(documentId()), limit(PAGE_SIZE));

    const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(q);
    if (snap.empty) break;

    cursor = snap.docs[snap.docs.length - 1];

    for (let i = 0; i < snap.docs.length; i += WRITE_BATCH_LIMIT) {
      const chunk = snap.docs.slice(i, i + WRITE_BATCH_LIMIT);
      const batch = writeBatch(db);
      chunk.forEach((d) => {
        batch.update(d.ref, {
          date: d.id,
          ordersCount: 0,
          totalSales: 0,
          cashTotal: 0,
          counterTotal: 0,
          itemCounts: {},
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
      updated += chunk.length;
    }

    if (snap.docs.length < PAGE_SIZE) break;
  }

  return updated;
}

async function bumpAllTableStateEpochs(): Promise<number> {
  if (!db) return 0;
  const snap = await getDocsFromServer(collection(db, 'tableStates'));
  if (snap.empty) return 0;

  let updated = 0;
  for (let i = 0; i < snap.docs.length; i += WRITE_BATCH_LIMIT) {
    const chunk = snap.docs.slice(i, i + WRITE_BATCH_LIMIT);
    const batch = writeBatch(db);
    chunk.forEach((d) => {
      const prevEpoch = Number(d.data()?.epoch || 1);
      const nextEpoch = Math.max(2, (Number.isInteger(prevEpoch) && prevEpoch >= 1 ? prevEpoch : 1) + 1);
      batch.update(d.ref, {
        epoch: nextEpoch,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
    updated += chunk.length;
  }
  return updated;
}

/**
 * Executes a verified, paginated, batched reset of operational restaurant data.
 * Never runs without server-verified owner role and exact confirmation sentence.
 * Always writes an immutable audit log record with owner UID, timestamp, and scope.
 * Never reports success if any collection fails to delete or reset.
 */
export async function executeOwnerWebDataReset(params: {
  options: ResetScopeOptions;
  confirmationInput: string;
  reauthenticated: boolean;
  onProgress?: (progress: ResetProgressUpdate) => void;
}): Promise<ResetExecutionResult> {
  if (activeResetPromise) {
    throw new Error('A data reset is already in progress.');
  }

  if (!isFirebaseConfigured || !db || !auth?.currentUser) {
    throw new Error('Firebase is not configured or owner session is missing.');
  }

  if (!params.reauthenticated) {
    throw new Error('Password re-authentication is required before resetting data.');
  }

  if (!isExactResetConfirmation(params.confirmationInput)) {
    throw new Error(`Confirmation text must match "${RESET_CONFIRMATION_SENTENCE}" exactly.`);
  }

  const currentUser = auth.currentUser;
  const isOwner = await verifyServerOwnerRole(currentUser);
  if (!isOwner) {
    throw new Error('Only a Firestore-verified owner account can reset restaurant data.');
  }

  const { options, onProgress } = params;
  const scopeSummary = buildResetScopeSummary(options);

  const run = (async (): Promise<ResetExecutionResult> => {
    const deletedCounts: Record<string, number> = {};
    const failedSteps: ResetStepFailure[] = [];
    let zeroedStatsCount = 0;
    let totalAffected = 0;

    const steps: {
      target: string;
      label: string;
      run: () => Promise<number>;
    }[] = [
      {
        target: 'kitchenOrders',
        label: 'Deleting kitchen tickets...',
        run: async () => {
          const n = await deleteCollectionPaginated('kitchenOrders');
          deletedCounts.kitchenOrders = n;
          return n;
        },
      },
      {
        target: 'wifiGrants',
        label: 'Deleting temporary WiFi grants...',
        run: async () => {
          const n = await deleteCollectionPaginated('wifiGrants');
          deletedCounts.wifiGrants = n;
          return n;
        },
      },
      {
        target: 'calls',
        label: 'Deleting waiter calls...',
        run: async () => {
          const n = await deleteCollectionPaginated('calls');
          deletedCounts.calls = n;
          return n;
        },
      },
      {
        target: 'orders',
        label: 'Deleting orders, order history & bill requests...',
        run: async () => {
          const n = await deleteCollectionPaginated('orders');
          deletedCounts.orders = n;
          return n;
        },
      },
      {
        target: 'tableSessions',
        label: 'Deleting & invalidating customer table sessions...',
        run: async () => {
          const [deletedSessions, bumpedStates] = await Promise.all([
            deleteCollectionPaginated('tableSessions'),
            bumpAllTableStateEpochs(),
          ]);
          deletedCounts.tableSessions = deletedSessions;
          return deletedSessions + bumpedStates;
        },
      },
      {
        target: 'dailyStats',
        label: 'Resetting sales & dashboard statistics...',
        run: async () => {
          const n = await resetDailyStatsCounters();
          zeroedStatsCount = n;
          return n;
        },
      },
    ];

    if (options.includeReviews) {
      steps.push(
        {
          target: 'reviews',
          label: 'Deleting guest reviews...',
          run: async () => {
            const n = await deleteCollectionPaginated('reviews');
            deletedCounts.reviews = n;
            return n;
          },
        },
        {
          target: 'reviewRewards',
          label: 'Deleting review reward coupons...',
          run: async () => {
            const n = await deleteCollectionPaginated('reviewRewards');
            deletedCounts.reviewRewards = n;
            return n;
          },
        }
      );
    }

    if (options.includeMenu) {
      steps.push({
        target: 'menu',
        label: 'Deleting menu items...',
        run: async () => {
          const n = await deleteCollectionPaginated('menu');
          deletedCounts.menu = n;
          return n;
        },
      });
    }

    if (options.includeTableMappings) {
      steps.push({
        target: 'tableMappings',
        label: 'Deleting table QR mappings & codes...',
        run: async () => {
          const res = await deleteTableMappingsAndCodesAtomic();
          deletedCounts.tableMappings = res.mappingsDeleted;
          deletedCounts.tableCodes = res.codesDeleted;
          return res.mappingsDeleted + res.codesDeleted;
        },
      });
    }

    const totalTargets = steps.length;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      onProgress?.({
        stepLabel: step.label,
        completedTargets: i,
        totalTargets,
        affectedRecords: totalAffected,
      });

      try {
        const count = await step.run();
        totalAffected += count;
      } catch (err) {
        failedSteps.push({
          target: step.target,
          error: err instanceof Error ? err.message : 'Operation failed.',
        });
      }

      onProgress?.({
        stepLabel: step.label,
        completedTargets: i + 1,
        totalTargets,
        affectedRecords: totalAffected,
      });
    }

    let auditRecorded = false;
    try {
      const statusText =
        failedSteps.length === 0
          ? `Reset ok (${totalAffected} records): ${scopeSummary}`
          : `Partial reset (${totalAffected} ok, ${failedSteps.length} failed [${failedSteps.map((f) => f.target).join(',')}]): ${scopeSummary}`;

      await addDoc(collection(db, 'auditLogs'), {
        action: 'web_data_reset',
        actorUid: currentUser.uid,
        targetId: 'restaurant_data',
        summary: sanitizeText(statusText, 240),
        createdAt: serverTimestamp(),
      });
      auditRecorded = true;
    } catch (err) {
      failedSteps.push({
        target: 'auditLogs',
        error: err instanceof Error ? err.message : 'Could not record reset audit entry.',
      });
    }

    return {
      succeeded: failedSteps.length === 0 && auditRecorded,
      auditRecorded,
      deletedCounts,
      zeroedStatsCount,
      failedSteps,
      scopeSummary,
    };
  })();

  activeResetPromise = run;
  try {
    return await run;
  } finally {
    activeResetPromise = null;
  }
}
