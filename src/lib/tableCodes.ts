import {
  collection,
  doc,
  getDocsFromServer,
  runTransaction,
  serverTimestamp,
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
      const existingSnap = await tx.get(mappingRef);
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
    const mappingSnap = await tx.get(mappingRef);
    const oldCode = mappingSnap.exists()
      ? String(mappingSnap.data()?.code || '').toLowerCase()
      : '';
    const existingCreatedAt = mappingSnap.exists() ? mappingSnap.data()?.createdAt : null;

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

      return candidate;
    }

    throw new Error(`Could not regenerate a unique code for Table ${tableId}.`);
  });

  void logOwnerAction(
    'table_code_regenerated',
    `table_${tableId}`,
    `Regenerated random QR code for Table ${tableId} (${nextCode})`
  );

  return nextCode;
}
