import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTableCodeParam,
  isValidTableSessionId,
} from './qrParams';
import {
  computeTableSessionExpiresAtMs,
  evaluateTableSessionValidity,
  EXPIRED_TABLE_SESSION_MESSAGE,
  generateTableSessionId,
  POST_PAYMENT_SESSION_TIMEOUT_MS,
  TABLE_SESSION_TTL_MS,
} from './tableSessions';

describe('Table Session Validation', () => {
  it('generates URL-safe high-entropy session IDs accepted by Firestore rules', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const id = generateTableSessionId();
      assert.equal(isValidTableSessionId(id), true);
      assert.equal(ids.has(id), false);
      ids.add(id);
    }
  });

  it('extracts optional session param without breaking table QR parsing', () => {
    const sid = generateTableSessionId();
    const parsed = extractTableCodeParam(`?table=hdu1v33&session=${sid}`);
    assert.equal(parsed.validTableCode, 'hdu1v33');
    assert.equal(parsed.rawSessionParam, sid);
    assert.equal(parsed.validSessionId, sid);

    const malformed = extractTableCodeParam('?table=hdu1v33&session=short');
    assert.equal(malformed.validTableCode, 'hdu1v33');
    assert.equal(malformed.rawSessionParam, 'short');
    assert.equal(malformed.validSessionId, '');
  });

  it('accepts an active session matching UID, table, QR code, epoch, and TTL', () => {
    const nowMs = Date.now();
    const createdAtMs = nowMs - 15 * 60 * 1000;
    const sid = generateTableSessionId();
    const res = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '4',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 3,
        status: 'active',
        createdAtMs,
        lastPaidAtMs: null,
      },
      expectedSessionId: sid,
      expectedTableId: '4',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_user_1',
      currentEpoch: 3,
      nowMs,
    });
    assert.deepEqual(res, {
      valid: true,
      sessionId: sid,
      tableId: '4',
      epoch: 3,
      createdAtMs,
      lastPaidAtMs: null,
      expiresAtMs: createdAtMs + TABLE_SESSION_TTL_MS,
    });
  });

  it('enforces a 10-minute post-payment inactivity countdown and restarts only on newer payment', () => {
    const sid = generateTableSessionId();
    const createdAtMs = 1_700_000_000_000;
    const firstPaidAtMs = createdAtMs + 12 * 60 * 1000;

    // 1. Remains active at 9m59s after first successful payment
    const withinWindow = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '2',
        tableCode: 'k9x2p7a',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs,
        lastPaidAtMs: firstPaidAtMs,
      },
      expectedSessionId: sid,
      expectedTableId: '2',
      expectedTableCode: 'k9x2p7a',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs: firstPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS - 1000,
    });
    assert.equal(withinWindow.valid, true);
    if (withinWindow.valid) {
      assert.equal(
        withinWindow.expiresAtMs,
        firstPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS
      );
    }

    // 2. Automatically expires once 10 minutes pass without a newer successful payment
    const expiredAtTenMin = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '2',
        tableCode: 'k9x2p7a',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs,
        lastPaidAtMs: firstPaidAtMs,
      },
      expectedSessionId: sid,
      expectedTableId: '2',
      expectedTableCode: 'k9x2p7a',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs: firstPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS,
    });
    assert.equal(expiredAtTenMin.valid, false);
    if (!expiredAtTenMin.valid) {
      assert.equal(expiredAtTenMin.reason, 'payment_inactivity_expired');
      assert.equal(expiredAtTenMin.message, EXPIRED_TABLE_SESSION_MESSAGE);
    }

    // 3. Subsequent successful payment within those 10 minutes restarts countdown from latest payment
    const secondPaidAtMs = firstPaidAtMs + 7 * 60 * 1000;
    const restartedWindow = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '2',
        tableCode: 'k9x2p7a',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs,
        lastPaidAtMs: secondPaidAtMs,
      },
      expectedSessionId: sid,
      expectedTableId: '2',
      expectedTableCode: 'k9x2p7a',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs: firstPaidAtMs + 12 * 60 * 1000,
    });
    assert.equal(restartedWindow.valid, true);
    if (restartedWindow.valid) {
      assert.equal(
        restartedWindow.expiresAtMs,
        secondPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS
      );
    }

    // 4. Expires 10 minutes after the latest payment
    const expiredAfterSecond = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '2',
        tableCode: 'k9x2p7a',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs,
        lastPaidAtMs: secondPaidAtMs,
      },
      expectedSessionId: sid,
      expectedTableId: '2',
      expectedTableCode: 'k9x2p7a',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs: secondPaidAtMs + POST_PAYMENT_SESSION_TIMEOUT_MS + 1,
    });
    assert.equal(expiredAfterSecond.valid, false);
    if (!expiredAfterSecond.valid) {
      assert.equal(expiredAfterSecond.reason, 'payment_inactivity_expired');
    }

    // 5. Expiry deadline caps at 6-hour max visit TTL when payment occurs near end of 6 hours
    const latePaidAtMs = createdAtMs + TABLE_SESSION_TTL_MS - 2 * 60 * 1000;
    assert.equal(
      computeTableSessionExpiresAtMs({ createdAtMs, lastPaidAtMs: latePaidAtMs }),
      createdAtMs + TABLE_SESSION_TTL_MS
    );
  });

  it('rejects closed sessions and stale-epoch history URLs with the exact expired message', () => {
    const nowMs = Date.now();
    const sid = generateTableSessionId();

    const closedRes = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '1',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'closed',
        createdAtMs: nowMs - 5000,
      },
      expectedSessionId: sid,
      expectedTableId: '1',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs,
    });
    assert.equal(closedRes.valid, false);
    if (!closedRes.valid) {
      assert.equal(closedRes.reason, 'closed');
      assert.equal(closedRes.message, EXPIRED_TABLE_SESSION_MESSAGE);
    }

    const staleEpochRes = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '1',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs: nowMs - 5000,
      },
      expectedSessionId: sid,
      expectedTableId: '1',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_user_1',
      currentEpoch: 2,
      nowMs,
    });
    assert.equal(staleEpochRes.valid, false);
    if (!staleEpochRes.valid) {
      assert.equal(staleEpochRes.reason, 'epoch_mismatch');
      assert.equal(staleEpochRes.message, EXPIRED_TABLE_SESSION_MESSAGE);
    }
  });

  it('prevents cross-table tampering, cross-UID session reuse, missing sessions, and expired TTL', () => {
    const nowMs = Date.now();
    const sid = generateTableSessionId();

    // Cross-table tampering (session minted for Table 1 used on Table 2 URL)
    const crossTable = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '1',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs: nowMs - 1000,
      },
      expectedSessionId: sid,
      expectedTableId: '2',
      expectedTableCode: 'k9x2p7a',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs,
    });
    assert.equal(crossTable.valid, false);
    if (!crossTable.valid) assert.equal(crossTable.reason, 'table_mismatch');

    // Cross-UID hijacking
    const crossUid = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '1',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs: nowMs - 1000,
      },
      expectedSessionId: sid,
      expectedTableId: '1',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_attacker_2',
      currentEpoch: 1,
      nowMs,
    });
    assert.equal(crossUid.valid, false);
    if (!crossUid.valid) assert.equal(crossUid.reason, 'uid_mismatch');

    // TTL expired (> 6h)
    const ttlExpired = evaluateTableSessionValidity({
      sessionExists: true,
      session: {
        sessionId: sid,
        tableId: '1',
        tableCode: 'hdu1v33',
        uid: 'anon_user_1',
        epoch: 1,
        status: 'active',
        createdAtMs: nowMs - TABLE_SESSION_TTL_MS - 1000,
      },
      expectedSessionId: sid,
      expectedTableId: '1',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs,
    });
    assert.equal(ttlExpired.valid, false);
    if (!ttlExpired.valid) assert.equal(ttlExpired.reason, 'expired');

    // Missing session doc
    const missing = evaluateTableSessionValidity({
      sessionExists: false,
      session: null,
      expectedSessionId: sid,
      expectedTableId: '1',
      expectedTableCode: 'hdu1v33',
      expectedUid: 'anon_user_1',
      currentEpoch: 1,
      nowMs,
    });
    assert.equal(missing.valid, false);
    if (!missing.valid) assert.equal(missing.reason, 'missing');
  });
});
