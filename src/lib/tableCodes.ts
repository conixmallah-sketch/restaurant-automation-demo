import {
  collection,
  doc,
  getDocsFromServer,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../firebase';
import { logOwnerAction } from './auditLog';
import {
  clampNumberOfTables,
  generateRandomTableCode,
  isValidTableCode,
  isValidTableNumberStr,
} from './qrParams';

export interface EnsureTableCodesResult {
  createdTableIds: string[];
  totalTables: number;
}

/**
 * Generates one unique, random 7-character alphanumeric code per configured table
 * (1..min(50, numberOfTables)) that does not already have a saved mapping in Firestore.
 * Existing mappings are never overwritten on reload. Collision checks run inside
 * Firestore transactions against both `tableMappings/{tableId}` and `tableCodes/{code}`.
 */
export async function ensureMissingTableCodes(
  numberOfTables: number
): Promise<EnsureTableCodesResult> {
  const totalTables = clampNumberOfTables(numberOfTables);
  if (!isFirebaseConfigured || !db) {
    return { createdTableIds: [], totalTables };
  }

  const [mappingsSnap, codesSnap] = await Promise.all([
    getDocsFromServer(collection(db, 'tableMappings')),
    getDocsFromServer(collection(db, 'tableCodes')),
  ]);

  const existingByTable = new Map<string, string>();
  const usedCodes = new Set<string>();

  mappingsSnap.docs.forEach((d) => {
    const data = d.data();
    const tid = String(data.tableId || d.id);
    const code = String(data.code || '').toLowerCase();
    if (isValidTableNumberStr(tid) && isValidTableCode(code)) {
      existingByTable.set(tid, code);
      usedCodes.add(code);
    }
  });

  codesSnap.docs.forEach((d) => {
    const code = String(d.data()?.code || d.id).toLowerCase();
    if (isValidTableCode(code)) {
      usedCodes.add(code);
    }
  });

  const createdTableIds: string[] = [];

  for (let tableNum = 1; tableNum <= totalTables; tableNum += 1) {
    const tableId = String(tableNum);
    if (existingByTable.has(tableId)) {
      continue;
    }

    const assignedCode = await runTransaction(db, async (tx) => {
      const mappingRef = doc(db, 'tableMappings', tableId);
      const stateRef = doc(db, 'tableStates', tableId);
      const [existingSnap, stateSnap] = await Promise.all([
        tx.get(mappingRef),
        tx.get(stateRef),
      ]);
      const existingData = existingSnap.exists() ? existingSnap.data() : null;
      const oldCode = existingData ? String(existingData.code || '').toLowerCase() : '';
      const existingCreatedAt = existingData?.createdAt ?? null;
      if (existingSnap.exists() && isValidTableCode(oldCode)) {
        usedCodes.add(oldCode);
        return null;
      }

      for (let attempt = 0; attempt < 25; attempt += 1) {
        const candidate = generateRandomTableCode(usedCodes);
        const codeRef = doc(db, 'tableCodes', candidate);
        const codeSnap = await tx.get(codeRef);
        if (codeSnap.exists()) {
          usedCodes.add(candidate);
          continue;
        }

        if (oldCode && isValidTableCode(oldCode) && oldCode !== candidate) {
          tx.delete(doc(db, 'tableCodes', oldCode));
        }

        tx.set(mappingRef, {
          tableId,
          tableNumber: tableNum,
          code: candidate,
          createdAt: existingCreatedAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(codeRef, {
          code: candidate,
          tableNumber: tableNum,
          tableId,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (!stateSnap.exists()) {
          tx.set(stateRef, {
            tableId,
            tableNumber: tableNum,
            epoch: 1,
            updatedAt: serverTimestamp(),
          });
        }
        return candidate;
      }

      throw new Error(`Could not allocate a unique code for Table ${tableId}.`);
    });

    if (assignedCode) {
      usedCodes.add(assignedCode);
      existingByTable.set(tableId, assignedCode);
      createdTableIds.push(tableId);
    }
  }

  if (createdTableIds.length > 0) {
    void logOwnerAction(
      'table_codes_generated',
      'table_mappings',
      `Generated unique table codes for ${createdTableIds.length} table(s): ${createdTableIds.join(', ')}`
    );
  }

  return { createdTableIds, totalTables };
}

/**
 * Regenerates a single table's random 7-char code atomically while deleting its previous
 * `tableCodes/{oldCode}` lookup document and checking for collisions.
 */
export async function regenerateTableCode(tableNumber: number): Promise<string> {
  if (!isFirebaseConfigured || !db) {
    throw new Error('Firebase is not configured.');
  }
  const safeNum = Math.round(tableNumber);
  const tableId = String(safeNum);
  if (!isValidTableNumberStr(tableId)) {
    throw new Error('Invalid table number (must be 1 to 50).');
  }

  const codesSnap = await getDocsFromServer(collection(db, 'tableCodes'));
  const usedCodes = new Set<string>();
  codesSnap.docs.forEach((d) => {
    const code = String(d.data()?.code || d.id).toLowerCase();
    if (isValidTableCode(code)) {
      usedCodes.add(code);
    }
  });

  const nextCode = await runTransaction(db, async (tx) => {
    const mappingRef = doc(db, 'tableMappings', tableId);
    const stateRef = doc(db, 'tableStates', tableId);
    const [mappingSnap, stateSnap] = await Promise.all([
      tx.get(mappingRef),
      tx.get(stateRef),
    ]);
    const oldCode = mappingSnap.exists()
      ? String(mappingSnap.data()?.code || '').toLowerCase()
      : '';
    const existingCreatedAt = mappingSnap.exists() ? mappingSnap.data()?.createdAt : null;
    const prevEpoch = stateSnap.exists() ? Number(stateSnap.data()?.epoch || 1) : 1;
    const nextEpoch = Math.max(2, (Number.isInteger(prevEpoch) && prevEpoch >= 1 ? prevEpoch : 1) + 1);

    if (oldCode) usedCodes.add(oldCode);

    for (let attempt = 0; attempt < 25; attempt += 1) {
      const candidate = generateRandomTableCode(usedCodes);
      const nextCodeRef = doc(db, 'tableCodes', candidate);
      const nextCodeSnap = await tx.get(nextCodeRef);
      if (nextCodeSnap.exists()) {
        usedCodes.add(candidate);
        continue;
      }

      if (oldCode && isValidTableCode(oldCode) && oldCode !== candidate) {
        tx.delete(doc(db, 'tableCodes', oldCode));
      }

      tx.set(mappingRef, {
        tableId,
        tableNumber: safeNum,
        code: candidate,
        createdAt: existingCreatedAt ?? serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(nextCodeRef, {
        code: candidate,
        tableNumber: safeNum,
        tableId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(stateRef, {
        tableId,
        tableNumber: safeNum,
        epoch: nextEpoch,
        updatedAt: serverTimestamp(),
      });

      return candidate;
    }

    throw new Error(`Could not regenerate a unique code for Table ${tableId}.`);
  });

  // Mark any previously active sessions on this table as closed
  try {
    const sessSnap = await getDocsFromServer(
      query(collection(db, 'tableSessions'), where('tableId', '==', tableId))
    );
    const activeDocs = sessSnap.docs.filter((d) => d.data()?.status === 'active');
    for (let i = 0; i < activeDocs.length; i += 400) {
      const chunk = activeDocs.slice(i, i + 400);
      const batch = writeBatch(db);
      chunk.forEach((d) => {
        batch.update(d.ref, { status: 'closed', closedAt: serverTimestamp() });
      });
      await batch.commit();
    }
  } catch {
    // Epoch increment already invalidated old sessions server-side
  }

  void logOwnerAction(
    'table_code_regenerated',
    `table_${tableId}`,
    `Regenerated random QR code for Table ${tableId} (${nextCode})`
  );

  return nextCode;
}
