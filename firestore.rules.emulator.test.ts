/**
 * Automated Firebase Emulator Security Rules Test Suite for TableOrder.
 *
 * Verifies direct Firestore SDK access against firestore.rules for all 5 actor roles:
 *   1. Unauthorized / Unauthenticated user
 *   2. Anonymous customer
 *   3. Normal authenticated customer (non-staff)
 *   4. Kitchen staff (staff/{uid}.role === 'kitchen')
 *   5. Owner (staff/{uid}.role === 'owner')
 *
 * Run with:
 *   npm run test:rules
 * (Requires Firebase Local Emulator Suite & Java runtime)
 */

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-tableorder-security-audit';
const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');

const PUBLIC_SETTINGS_DATA = {
  name: 'Spice House',
  tagline: 'Modern Indian Kitchen',
  logoDataUrl: '',
  mapsLink: 'https://maps.google.com/?q=Spice+House',
  reviewLink: 'https://g.page/r/spice-house/review',
  phone: '+91 9876543210',
  numberOfTables: 12,
  prepTime: 15,
  offerText: '10% off on orders above 499',
};

const GUEST_WIFI_DATA = {
  wifiName: 'SpiceHouse_5G',
  wifiPass: 'Cardamom99!',
};

const OPS_SETTINGS_DATA = {
  retentionDays: 15,
};

const LEGACY_MAIN_DATA = {
  ...PUBLIC_SETTINGS_DATA,
  ...GUEST_WIFI_DATA,
  ...OPS_SETTINGS_DATA,
};

const MENU_ITEM_DATA = {
  name: 'Paneer Tikka',
  category: 'Starters',
  price: 280,
  description: 'Chargrilled cottage cheese',
  isVeg: true,
  spice: 'medium',
  bestseller: true,
  prepTime: 15,
  imageUrl: 'https://example.com/paneer.jpg',
  available: true,
};

function dbOf(ctx: RulesTestContext): Firestore {
  return ctx.firestore() as unknown as Firestore;
}

let testEnv: RulesTestEnvironment;

function unauthDb(): Firestore {
  return dbOf(testEnv.unauthenticatedContext());
}

function anonCustomerDb(uid = 'anon_cust_1'): Firestore {
  return dbOf(
    testEnv.authenticatedContext(uid, {
      provider_id: 'anonymous',
      firebase: { sign_in_provider: 'anonymous' },
    })
  );
}

function normalCustomerDb(uid = 'cust_normal_1'): Firestore {
  return dbOf(
    testEnv.authenticatedContext(uid, {
      email: `${uid}@example.com`,
      email_verified: true,
      firebase: { sign_in_provider: 'password' },
    })
  );
}

function kitchenDb(uid = 'kitchen_1'): Firestore {
  return dbOf(
    testEnv.authenticatedContext(uid, {
      email: 'kitchen@spicehouse.local',
      email_verified: true,
      firebase: { sign_in_provider: 'password' },
    })
  );
}

function ownerDb(uid = 'owner_1'): Firestore {
  return dbOf(
    testEnv.authenticatedContext(uid, {
      email: 'owner@spicehouse.local',
      email_verified: true,
      firebase: { sign_in_provider: 'password' },
    })
  );
}

async function seedBaselineData() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = dbOf(ctx);
    const now = Timestamp.now();

    // Staff directory
    await setDoc(doc(adminDb, 'staff', 'owner_1'), { role: 'owner' });
    await setDoc(doc(adminDb, 'staff', 'kitchen_1'), { role: 'kitchen' });

    // Split + legacy settings
    await setDoc(doc(adminDb, 'settings', 'public'), PUBLIC_SETTINGS_DATA);
    await setDoc(doc(adminDb, 'settings', 'guestWifi'), GUEST_WIFI_DATA);
    await setDoc(doc(adminDb, 'settings', 'ops'), OPS_SETTINGS_DATA);
    await setDoc(doc(adminDb, 'settings', 'main'), LEGACY_MAIN_DATA);

    // Menu
    await setDoc(doc(adminDb, 'menu', 'item_1'), MENU_ITEM_DATA);

    // Served order owned by anon_cust_1 (has unpaid active status -> qualifies for wifiGrant)
    await setDoc(doc(adminDb, 'orders', 'ord_anon_served'), {
      tableId: '1',
      uid: 'anon_cust_1',
      items: [{ id: 'item_1', qty: 2 }],
      note: 'Less spicy',
      status: 'served',
      payMethod: '',
      billRequested: false,
      couponCode: 'WELCOME10',
      createdAt: now,
      paidAt: null,
    });
    await setDoc(doc(adminDb, 'kitchenOrders', 'ord_anon_served'), {
      orderId: 'ord_anon_served',
      tableId: '1',
      items: [{ id: 'item_1', qty: 2 }],
      note: 'Less spicy',
      status: 'served',
      createdAt: now,
    });
    await setDoc(doc(adminDb, 'wifiGrants', 'anon_cust_1'), {
      uid: 'anon_cust_1',
      orderId: 'ord_anon_served',
      tableId: '1',
      grantedAt: now,
    });

    // New order owned by anon_cust_2 (for kitchen forward state tests)
    await setDoc(doc(adminDb, 'orders', 'ord_anon_new'), {
      tableId: '2',
      uid: 'anon_cust_2',
      items: [{ id: 'item_1', qty: 1 }],
      note: 'Extra lime',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
      createdAt: now,
      paidAt: null,
    });
    await setDoc(doc(adminDb, 'kitchenOrders', 'ord_anon_new'), {
      orderId: 'ord_anon_new',
      tableId: '2',
      items: [{ id: 'item_1', qty: 1 }],
      note: 'Extra lime',
      status: 'new',
      createdAt: now,
    });

    // Paid order owned by cust_normal_paid (must NOT qualify for guestWifi)
    await setDoc(doc(adminDb, 'orders', 'ord_paid_1'), {
      tableId: '3',
      uid: 'cust_normal_paid',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'paid',
      payMethod: 'counter',
      billRequested: true,
      couponCode: 'VIP50',
      createdAt: now,
      paidAt: now,
    });
    await setDoc(doc(adminDb, 'kitchenOrders', 'ord_paid_1'), {
      orderId: 'ord_paid_1',
      tableId: '3',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'paid',
      createdAt: now,
    });
    await setDoc(doc(adminDb, 'wifiGrants', 'cust_normal_paid'), {
      uid: 'cust_normal_paid',
      orderId: 'ord_paid_1',
      tableId: '3',
      grantedAt: now,
    });

    // Unreviewed paid order owned by anon_cust_1 (used for post-payment review tests)
    await setDoc(doc(adminDb, 'orders', 'ord_anon_paid'), {
      tableId: '1',
      uid: 'anon_cust_1',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'paid',
      payMethod: 'counter',
      billRequested: true,
      couponCode: '',
      createdAt: now,
      paidAt: now,
    });

    // Public review (sanitized) + private reviewReward + hidden review
    await setDoc(doc(adminDb, 'reviews', 'ord_paid_1'), {
      orderId: 'ord_paid_1',
      tableId: '3',
      rating: 5,
      tags: ['Great food'],
      comment: 'Loved the tikka!',
      hidden: false,
      createdAt: now,
    });
    await setDoc(doc(adminDb, 'reviewRewards', 'ord_paid_1'), {
      orderId: 'ord_paid_1',
      uid: 'cust_normal_paid',
      tableId: '3',
      couponCode: 'TO-9999',
      createdAt: now,
    });
    await setDoc(doc(adminDb, 'reviews', 'ord_hidden_rev'), {
      orderId: 'ord_hidden_rev',
      tableId: '4',
      rating: 1,
      tags: [],
      comment: 'Hidden feedback',
      hidden: true,
      createdAt: now,
    });

    // Waiter call
    await setDoc(doc(adminDb, 'calls', 'call_1'), {
      tableId: '1',
      uid: 'anon_cust_1',
      done: false,
      createdAt: now,
    });

    // DailyStats & AuditLog
    await setDoc(doc(adminDb, 'dailyStats', '2026-12-01'), {
      date: '2026-12-01',
      ordersCount: 1,
      totalSales: 280,
      cashTotal: 0,
      counterTotal: 280,
      itemCounts: { 'Paneer Tikka': 1 },
      updatedAt: now,
    });
    await setDoc(doc(adminDb, 'auditLogs', 'log_1'), {
      action: 'settings_updated',
      actorUid: 'owner_1',
      targetId: 'settings',
      summary: 'Updated settings',
      createdAt: now,
    });

    // Persistent 1:1 Table Mappings and Random 7-Char Table Codes (Spark-plan lookup)
    const sampleMappings: Array<[string, number, string]> = [
      ['1', 1, 'hdu1v33'],
      ['2', 2, 'k9x2p7a'],
      ['5', 5, 'm8q4w6z'],
      ['7', 7, 'p3n7r2x'],
      ['8', 8, 't6y9b4c'],
    ];
    for (const [tId, tNum, code] of sampleMappings) {
      await setDoc(doc(adminDb, 'tableMappings', tId), {
        tableId: tId,
        tableNumber: tNum,
        code,
        createdAt: now,
        updatedAt: now,
      });
      await setDoc(doc(adminDb, 'tableCodes', code), {
        code,
        tableNumber: tNum,
        tableId: tId,
        createdAt: now,
        updatedAt: now,
      });
    }
  });
}

describe('TableOrder Firestore Security Rules (5-Role Confidentiality & Integrity)', () => {
  before(async () => {
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules,
        host: '127.0.0.1',
        port: 8080,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seedBaselineData();
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  describe('1. Unauthenticated / Unauthorized user', () => {
    it('allows only settings/public, menu, and visible public reviews', async () => {
      const db = unauthDb();
      await assertSucceeds(getDoc(doc(db, 'settings', 'public')));
      await assertSucceeds(getDocs(collection(db, 'menu')));
      const visibleRevSnap = await assertSucceeds(
        getDocs(query(collection(db, 'reviews'), where('hidden', '==', false)))
      );
      visibleRevSnap.docs.forEach((d) => {
        const data = d.data();
        assert.equal('uid' in data, false);
        assert.equal('couponCode' in data, false);
      });
    });

    it('denies reading guestWifi, ops, main, orders, kitchenOrders, reviewRewards, wifiGrants, dailyStats, auditLogs, staff, and hidden reviews', async () => {
      const db = unauthDb();
      await assertFails(getDoc(doc(db, 'settings', 'guestWifi')));
      await assertFails(getDoc(doc(db, 'settings', 'ops')));
      await assertFails(getDoc(doc(db, 'settings', 'main')));
      await assertFails(getDocs(collection(db, 'settings')));
      await assertFails(getDoc(doc(db, 'orders', 'ord_anon_served')));
      await assertFails(getDocs(collection(db, 'orders')));
      await assertFails(getDoc(doc(db, 'kitchenOrders', 'ord_anon_served')));
      await assertFails(getDocs(collection(db, 'kitchenOrders')));
      await assertFails(getDoc(doc(db, 'reviewRewards', 'ord_paid_1')));
      await assertFails(getDocs(collection(db, 'reviewRewards')));
      await assertFails(getDoc(doc(db, 'wifiGrants', 'anon_cust_1')));
      await assertFails(getDoc(doc(db, 'dailyStats', '2026-12-01')));
      await assertFails(getDoc(doc(db, 'auditLogs', 'log_1')));
      await assertFails(getDoc(doc(db, 'staff', 'owner_1')));
      await assertFails(getDoc(doc(db, 'reviews', 'ord_hidden_rev')));
      await assertFails(getDocs(collection(db, 'reviews')));
    });

    it('denies all writes', async () => {
      const db = unauthDb();
      await assertFails(setDoc(doc(db, 'settings', 'public'), PUBLIC_SETTINGS_DATA));
      await assertFails(setDoc(doc(db, 'menu', 'hacked'), MENU_ITEM_DATA));
      await assertFails(setDoc(doc(db, 'staff', 'anon_hack'), { role: 'owner' }));
    });
  });

  describe('2. Anonymous customer', () => {
    it('blocks settings/guestWifi before ordering and blocks wifiGrants spoofing', async () => {
      const freshAnon = anonCustomerDb('anon_fresh');
      await assertFails(getDoc(doc(freshAnon, 'settings', 'guestWifi')));
      await assertFails(getDoc(doc(freshAnon, 'settings', 'ops')));
      await assertFails(getDoc(doc(freshAnon, 'settings', 'main')));

      // Cannot spoof wifiGrant referencing another user's active order
      await assertFails(
        setDoc(doc(freshAnon, 'wifiGrants', 'anon_fresh'), {
          uid: 'anon_fresh',
          orderId: 'ord_anon_served',
          tableId: '1',
          grantedAt: serverTimestamp(),
        })
      );
    });

    it('allows atomic order + kitchenOrder + wifiGrant creation with valid tableSession and unlocks settings/guestWifi while unpaid', async () => {
      const anonDb = anonCustomerDb('anon_fresh');
      const sessionId = 'sess_anon_fresh_t5_123456';
      await assertSucceeds(
        setDoc(doc(anonDb, 'tableSessions', sessionId), {
          sessionId,
          tableId: '5',
          tableCode: 'm8q4w6z',
          uid: 'anon_fresh',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );

      const batch = writeBatch(anonDb);
      batch.set(doc(anonDb, 'orders', 'ord_fresh_1'), {
        tableId: '5',
        uid: 'anon_fresh',
        sessionId,
        items: [{ id: 'item_1', qty: 1 }],
        note: 'No onion',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      batch.set(doc(anonDb, 'kitchenOrders', 'ord_fresh_1'), {
        orderId: 'ord_fresh_1',
        tableId: '5',
        items: [{ id: 'item_1', qty: 1 }],
        note: 'No onion',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      batch.set(doc(anonDb, 'wifiGrants', 'anon_fresh'), {
        uid: 'anon_fresh',
        orderId: 'ord_fresh_1',
        tableId: '5',
        grantedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());

      const wifiSnap = await assertSucceeds(getDoc(doc(anonDb, 'settings', 'guestWifi')));
      assert.equal(wifiSnap.data()?.wifiName, GUEST_WIFI_DATA.wifiName);

      // Cannot bypass atomic kitchenOrder creation
      await assertFails(
        setDoc(doc(anonDb, 'orders', 'ord_unpaired'), {
          tableId: '5',
          uid: 'anon_fresh',
          sessionId,
          items: [{ id: 'item_1', qty: 1 }],
          note: '',
          status: 'new',
          payMethod: '',
          billRequested: false,
          couponCode: '',
          createdAt: serverTimestamp(),
          paidAt: null,
        })
      );

      // Rejects orders and waiter calls targeting unconfigured (> numberOfTables=12) or non-numeric tableIds
      for (const badTableId of ['99', 'hacked', '0']) {
        const badBatch = writeBatch(anonDb);
        badBatch.set(doc(anonDb, 'orders', `ord_bad_${badTableId}`), {
          tableId: badTableId,
          uid: 'anon_fresh',
          sessionId,
          items: [{ id: 'item_1', qty: 1 }],
          note: '',
          status: 'new',
          payMethod: '',
          billRequested: false,
          couponCode: '',
          createdAt: serverTimestamp(),
          paidAt: null,
        });
        badBatch.set(doc(anonDb, 'kitchenOrders', `ord_bad_${badTableId}`), {
          orderId: `ord_bad_${badTableId}`,
          tableId: badTableId,
          items: [{ id: 'item_1', qty: 1 }],
          note: '',
          status: 'new',
          createdAt: serverTimestamp(),
        });
        await assertFails(badBatch.commit());
        await assertFails(
          setDoc(doc(anonDb, 'calls', `call_bad_${badTableId}`), {
            tableId: badTableId,
            uid: 'anon_fresh',
            sessionId,
            done: false,
            createdAt: serverTimestamp(),
          })
        );
      }
    });

    it('blocks unpaid reviews, cross-customer reviews, duplicate reviews, and allows one atomic post-payment review + reviewReward', async () => {
      const cust1 = anonCustomerDb('anon_cust_1');
      const cust2 = anonCustomerDb('anon_cust_2');

      // Cannot read other customer's order, kitchenOrder, or reviewReward
      await assertFails(getDoc(doc(cust2, 'orders', 'ord_anon_served')));
      await assertFails(getDoc(doc(cust2, 'kitchenOrders', 'ord_anon_served')));
      await assertFails(getDoc(doc(cust1, 'reviewRewards', 'ord_paid_1')));

      // Rejects rating an unpaid (served) or pending (new) order
      await assertFails(
        setDoc(doc(cust1, 'reviews', 'ord_anon_served'), {
          orderId: 'ord_anon_served',
          tableId: '1',
          rating: 5,
          tags: [],
          comment: 'Served but unpaid',
          hidden: false,
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(cust2, 'reviews', 'ord_anon_new'), {
          orderId: 'ord_anon_new',
          tableId: '2',
          rating: 4,
          tags: [],
          comment: 'Still new',
          hidden: false,
          createdAt: serverTimestamp(),
        })
      );

      // Rejects rating another customer's paid order
      await assertFails(
        setDoc(doc(cust2, 'reviews', 'ord_anon_paid'), {
          orderId: 'ord_anon_paid',
          tableId: '1',
          rating: 1,
          tags: [],
          comment: 'Not my order',
          hidden: false,
          createdAt: serverTimestamp(),
        })
      );

      // Rejects writing uid or couponCode onto public reviews/{orderId}
      await assertFails(
        setDoc(doc(cust1, 'reviews', 'ord_anon_paid'), {
          orderId: 'ord_anon_paid',
          uid: 'anon_cust_1',
          tableId: '1',
          rating: 5,
          tags: ['Fast'],
          comment: 'Nice',
          couponCode: 'TO-1234',
          hidden: false,
          createdAt: serverTimestamp(),
        })
      );

      // Allows atomic public review (sanitized) + private reviewReward strictly after payment
      const revBatch = writeBatch(cust1);
      revBatch.set(doc(cust1, 'reviews', 'ord_anon_paid'), {
        orderId: 'ord_anon_paid',
        tableId: '1',
        rating: 5,
        tags: [],
        comment: 'Delicious!',
        hidden: false,
        createdAt: serverTimestamp(),
      });
      revBatch.set(doc(cust1, 'reviewRewards', 'ord_anon_paid'), {
        orderId: 'ord_anon_paid',
        uid: 'anon_cust_1',
        tableId: '1',
        couponCode: 'TO-5511',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(revBatch.commit());

      // Rejects duplicate review / update on the same paid order
      await assertFails(
        setDoc(doc(cust1, 'reviews', 'ord_anon_paid'), {
          orderId: 'ord_anon_paid',
          tableId: '1',
          rating: 2,
          tags: [],
          comment: 'Second try',
          hidden: false,
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(cust1, 'reviews', 'ord_anon_paid'), {
          rating: 2,
          comment: 'Updated',
        })
      );
    });
  });

  describe('3. Normal authenticated customer (non-staff)', () => {
    it('revokes settings/guestWifi once their order is paid and blocks all admin/staff resources', async () => {
      const paidCust = normalCustomerDb('cust_normal_paid');
      const otherCust = normalCustomerDb('cust_normal_other');

      // Paid customer loses settings/guestWifi read even if wifiGrant doc still exists
      await assertFails(getDoc(doc(paidCust, 'settings', 'guestWifi')));
      // Paid customer CAN read their own reviewReward
      await assertSucceeds(getDoc(doc(paidCust, 'reviewRewards', 'ord_paid_1')));
      // Other customer CANNOT read paid customer's reviewReward or orders
      await assertFails(getDoc(doc(otherCust, 'reviewRewards', 'ord_paid_1')));
      await assertFails(getDoc(doc(otherCust, 'orders', 'ord_paid_1')));

      // Cannot read ops, main, dailyStats, auditLogs, or list kitchenOrders/settings
      await assertFails(getDoc(doc(otherCust, 'settings', 'ops')));
      await assertFails(getDoc(doc(otherCust, 'settings', 'main')));
      await assertFails(getDocs(collection(otherCust, 'settings')));
      await assertFails(getDocs(collection(otherCust, 'kitchenOrders')));
      await assertFails(getDoc(doc(otherCust, 'dailyStats', '2026-12-01')));
      await assertFails(getDoc(doc(otherCust, 'auditLogs', 'log_1')));

      // Cannot escalate privileges
      await assertFails(setDoc(doc(otherCust, 'staff', 'cust_normal_other'), { role: 'owner' }));
      await assertFails(updateDoc(doc(otherCust, 'menu', 'item_1'), { price: 1 }));
    });
  });

  describe('4. Kitchen staff', () => {
    it('completely blocks reading/listing orders, settings/ops, settings/guestWifi, settings/main, reviewRewards, dailyStats, and auditLogs', async () => {
      const db = kitchenDb('kitchen_1');
      await assertFails(getDoc(doc(db, 'orders', 'ord_anon_new')));
      await assertFails(getDocs(collection(db, 'orders')));
      await assertFails(getDoc(doc(db, 'settings', 'ops')));
      await assertFails(getDoc(doc(db, 'settings', 'guestWifi')));
      await assertFails(getDoc(doc(db, 'settings', 'main')));
      await assertFails(getDocs(collection(db, 'settings')));
      await assertFails(getDoc(doc(db, 'reviewRewards', 'ord_paid_1')));
      await assertFails(getDocs(collection(db, 'reviewRewards')));
      await assertFails(getDoc(doc(db, 'wifiGrants', 'anon_cust_1')));
      await assertFails(getDoc(doc(db, 'dailyStats', '2026-12-01')));
      await assertFails(getDoc(doc(db, 'auditLogs', 'log_1')));

      // Can read settings/public and staff/{own}
      await assertSucceeds(getDoc(doc(db, 'settings', 'public')));
      await assertSucceeds(getDoc(doc(db, 'staff', 'kitchen_1')));
    });

    it('reads active kitchenOrders (!= paid), enforces forward-only status transitions, and blocks paid/tampered mutations', async () => {
      const db = kitchenDb('kitchen_1');
      const activeSnap = await assertSucceeds(
        getDocs(query(collection(db, 'kitchenOrders'), where('status', '!=', 'paid')))
      );
      assert.equal(activeSnap.docs.length, 2);
      activeSnap.docs.forEach((d) => {
        const data = d.data();
        assert.equal('uid' in data, false);
        assert.equal('payMethod' in data, false);
        assert.equal('couponCode' in data, false);
        assert.equal('billRequested' in data, false);
      });

      // Blocked from reading paid kitchenOrder or listing all kitchenOrders unfiltered
      await assertFails(getDoc(doc(db, 'kitchenOrders', 'ord_paid_1')));
      await assertFails(getDocs(collection(db, 'kitchenOrders')));

      // Forward transition allowed: new -> preparing -> ready -> served
      await assertSucceeds(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { status: 'preparing' }));
      await assertSucceeds(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { status: 'ready' }));
      await assertSucceeds(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { status: 'served' }));

      // Blocked from marking paid or reverting backwards or editing note/items
      await assertFails(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { status: 'paid' }));
      await assertFails(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { status: 'preparing' }));
      await assertFails(updateDoc(doc(db, 'kitchenOrders', 'ord_anon_new'), { note: 'tampered' }));
      await assertFails(deleteDoc(doc(db, 'kitchenOrders', 'ord_anon_new')));

      // Can resolve waiter calls & toggle menu availability, but cannot alter menu price
      await assertSucceeds(updateDoc(doc(db, 'calls', 'call_1'), { done: true }));
      await assertSucceeds(updateDoc(doc(db, 'menu', 'item_1'), { available: false }));
      await assertFails(updateDoc(doc(db, 'menu', 'item_1'), { price: 999 }));
    });
  });

  describe('5. Owner', () => {
    it('can manage split settings, read legacy settings/main (without deleting it), manage orders + kitchenOrders + reviewRewards + dailyStats + auditLogs', async () => {
      const db = ownerDb('owner_1');

      await assertSucceeds(getDoc(doc(db, 'settings', 'public')));
      await assertSucceeds(getDoc(doc(db, 'settings', 'guestWifi')));
      await assertSucceeds(getDoc(doc(db, 'settings', 'ops')));
      await assertSucceeds(getDoc(doc(db, 'settings', 'main')));

      // Atomic split settings write succeeds; deleting settings/* is denied
      const settingsBatch = writeBatch(db);
      settingsBatch.set(doc(db, 'settings', 'public'), { ...PUBLIC_SETTINGS_DATA, prepTime: 20 });
      settingsBatch.set(doc(db, 'settings', 'guestWifi'), { wifiName: 'NewWifi', wifiPass: 'Pass1234' });
      settingsBatch.set(doc(db, 'settings', 'ops'), { retentionDays: 30 });
      await assertSucceeds(settingsBatch.commit());
      await assertFails(deleteDoc(doc(db, 'settings', 'main')));

      // Can read reviewRewards & hidden reviews
      await assertSucceeds(getDoc(doc(db, 'reviewRewards', 'ord_paid_1')));
      await assertSucceeds(getDoc(doc(db, 'reviews', 'ord_hidden_rev')));

      // Can migrate a legacy review by scrubbing uid/couponCode and writing reviewReward
      await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
        const adminDb = dbOf(adminCtx);
        await setDoc(doc(adminDb, 'reviews', 'ord_legacy_1'), {
          orderId: 'ord_legacy_1',
          uid: 'legacy_cust',
          tableId: '6',
          rating: 4,
          tags: ['Good'],
          comment: 'Nice service',
          couponCode: 'TO-1122',
          hidden: false,
          createdAt: Timestamp.now(),
        });
      });

      const migBatch = writeBatch(db);
      migBatch.set(doc(db, 'reviewRewards', 'ord_legacy_1'), {
        orderId: 'ord_legacy_1',
        uid: 'legacy_cust',
        tableId: '6',
        couponCode: 'TO-1122',
        createdAt: Timestamp.now(),
      });
      migBatch.update(doc(db, 'reviews', 'ord_legacy_1'), {
        uid: deleteField(),
        couponCode: deleteField(),
      });
      await assertSucceeds(migBatch.commit());

      // Can mark order paid + sync kitchenOrder + update dailyStats + write auditLog
      const payBatch = writeBatch(db);
      payBatch.update(doc(db, 'orders', 'ord_anon_served'), {
        status: 'paid',
        payMethod: 'counter',
        billRequested: true,
        paidAt: serverTimestamp(),
      });
      payBatch.update(doc(db, 'kitchenOrders', 'ord_anon_served'), {
        status: 'paid',
      });
      payBatch.set(doc(db, 'dailyStats', '2026-12-03'), {
        date: '2026-12-03',
        ordersCount: 1,
        totalSales: 560,
        cashTotal: 0,
        counterTotal: 560,
        itemCounts: { 'Paneer Tikka': 2 },
        updatedAt: serverTimestamp(),
      });
      payBatch.set(doc(db, 'auditLogs', 'log_pay_1'), {
        action: 'payment_received',
        actorUid: 'owner_1',
        targetId: 'table_1',
        summary: 'Paid table 1',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(payBatch.commit());

      // Audit logs & dailyStats are protected against tampering/deletion; staff writes blocked
      await assertFails(deleteDoc(doc(db, 'dailyStats', '2026-12-03')));
      await assertFails(updateDoc(doc(db, 'auditLogs', 'log_pay_1'), { summary: 'altered' }));
      await assertFails(deleteDoc(doc(db, 'auditLogs', 'log_pay_1')));
      await assertFails(setDoc(doc(db, 'staff', 'someone_else'), { role: 'kitchen' }));
    });
  });

  describe('6. Multi-Customer Same-Table Isolation & Waiter Calls', () => {
    it('allows two independent anonymous customers at the same table to place isolated orders and allows owner partial settlement', async () => {
      const custA = anonCustomerDb('anon_table7_a');
      const custB = anonCustomerDb('anon_table7_b');
      const owner = ownerDb('owner_1');
      const sessA = 'sess_table7_a_1234567890';
      const sessB = 'sess_table7_b_1234567890';

      await assertSucceeds(
        setDoc(doc(custA, 'tableSessions', sessA), {
          sessionId: sessA,
          tableId: '7',
          tableCode: 'p3n7r2x',
          uid: 'anon_table7_a',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );
      await assertSucceeds(
        setDoc(doc(custB, 'tableSessions', sessB), {
          sessionId: sessB,
          tableId: '7',
          tableCode: 'p3n7r2x',
          uid: 'anon_table7_b',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );

      const batchA = writeBatch(custA);
      batchA.set(doc(custA, 'orders', 'ord_t7_a'), {
        tableId: '7',
        uid: 'anon_table7_a',
        sessionId: sessA,
        items: [{ id: 'item_1', qty: 1 }],
        note: 'No chili',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      batchA.set(doc(custA, 'kitchenOrders', 'ord_t7_a'), {
        orderId: 'ord_t7_a',
        tableId: '7',
        items: [{ id: 'item_1', qty: 1 }],
        note: 'No chili',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      batchA.set(doc(custA, 'wifiGrants', 'anon_table7_a'), {
        uid: 'anon_table7_a',
        orderId: 'ord_t7_a',
        tableId: '7',
        grantedAt: serverTimestamp(),
      });
      await assertSucceeds(batchA.commit());

      const batchB = writeBatch(custB);
      batchB.set(doc(custB, 'orders', 'ord_t7_b'), {
        tableId: '7',
        uid: 'anon_table7_b',
        sessionId: sessB,
        items: [{ id: 'item_1', qty: 2 }],
        note: 'Extra mint',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      batchB.set(doc(custB, 'kitchenOrders', 'ord_t7_b'), {
        orderId: 'ord_t7_b',
        tableId: '7',
        items: [{ id: 'item_1', qty: 2 }],
        note: 'Extra mint',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      batchB.set(doc(custB, 'wifiGrants', 'anon_table7_b'), {
        uid: 'anon_table7_b',
        orderId: 'ord_t7_b',
        tableId: '7',
        grantedAt: serverTimestamp(),
      });
      await assertSucceeds(batchB.commit());

      // Customer A can query own orders on Table 7, but cannot read or mutate Customer B's order on Table 7
      const snapA = await assertSucceeds(
        getDocs(query(collection(custA, 'orders'), where('uid', '==', 'anon_table7_a')))
      );
      assert.equal(snapA.docs.length, 1);
      assert.equal(snapA.docs[0].id, 'ord_t7_a');

      await assertFails(getDoc(doc(custA, 'orders', 'ord_t7_b')));
      await assertFails(
        updateDoc(doc(custA, 'orders', 'ord_t7_b'), { billRequested: true, payMethod: 'cash' })
      );

      // Owner can read both Table 7 orders and settle Customer A independently without affecting Customer B
      const ownerTable7 = await assertSucceeds(
        getDocs(query(collection(owner, 'orders'), where('status', '!=', 'paid')))
      );
      const table7Docs = ownerTable7.docs.filter((d) => d.data().tableId === '7');
      assert.equal(table7Docs.length, 2);

      const settleBatch = writeBatch(owner);
      settleBatch.update(doc(owner, 'orders', 'ord_t7_a'), {
        status: 'paid',
        payMethod: 'counter',
        paidAt: serverTimestamp(),
      });
      settleBatch.update(doc(owner, 'kitchenOrders', 'ord_t7_a'), { status: 'paid' });
      await assertSucceeds(settleBatch.commit());

      const orderBSnap = await assertSucceeds(getDoc(doc(custB, 'orders', 'ord_t7_b')));
      assert.equal(orderBSnap.data()?.status, 'new');
    });

    it('isolates waiter calls between customers and lets staff resolve them', async () => {
      const custA = anonCustomerDb('anon_call_a');
      const custB = anonCustomerDb('anon_call_b');
      const owner = ownerDb('owner_1');
      const sessCallA = 'sess_call8_a_1234567890';
      const sessCallB = 'sess_call8_b_1234567890';

      await assertSucceeds(
        setDoc(doc(custA, 'tableSessions', sessCallA), {
          sessionId: sessCallA,
          tableId: '8',
          tableCode: 't6y9b4c',
          uid: 'anon_call_a',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );
      await assertSucceeds(
        setDoc(doc(custB, 'tableSessions', sessCallB), {
          sessionId: sessCallB,
          tableId: '8',
          tableCode: 't6y9b4c',
          uid: 'anon_call_b',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );

      await assertSucceeds(
        setDoc(doc(custA, 'calls', 'call_t8_a'), {
          tableId: '8',
          uid: 'anon_call_a',
          sessionId: sessCallA,
          done: false,
          createdAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(custB, 'calls', 'call_t8_b'), {
          tableId: '8',
          uid: 'anon_call_b',
          sessionId: sessCallB,
          done: false,
          createdAt: serverTimestamp(),
        })
      );

      // Customer cannot read another customer's call or resolve own call
      await assertFails(getDoc(doc(custA, 'calls', 'call_t8_b')));
      await assertFails(updateDoc(doc(custA, 'calls', 'call_t8_a'), { done: true }));

      // Owner can list active calls and mark resolved
      const ownerCalls = await assertSucceeds(
        getDocs(query(collection(owner, 'calls'), where('done', '==', false)))
      );
      assert.equal(ownerCalls.docs.some((d) => d.id === 'call_t8_a'), true);
      await assertSucceeds(updateDoc(doc(owner, 'calls', 'call_t8_a'), { done: true }));
    });
  });

  describe('7. Persistent Random Table Codes (tableMappings & tableCodes, Max 50 Tables)', () => {
    it('restricts tableMappings strictly to owner and allows single-doc tableCodes lookup without listing', async () => {
      const cust = anonCustomerDb('anon_fresh');
      const normalCust = normalCustomerDb('cust_normal_1');
      const kitchen = kitchenDb('kitchen_1');
      const owner = ownerDb('owner_1');
      const unauth = unauthDb();

      // Customers, kitchen, and unauthenticated users cannot read or list tableMappings
      for (const actorDb of [unauth, cust, normalCust, kitchen]) {
        await assertFails(getDoc(doc(actorDb, 'tableMappings', '1')));
        await assertFails(getDocs(collection(actorDb, 'tableMappings')));
      }

      // Single-doc lookup on tableCodes/{exact7CharCode} succeeds, but collection listing is blocked for non-owners
      for (const actorDb of [unauth, cust, normalCust, kitchen]) {
        const snap = await assertSucceeds(getDoc(doc(actorDb, 'tableCodes', 'hdu1v33')));
        assert.equal(snap.data()?.tableNumber, 1);
        await assertFails(getDocs(collection(actorDb, 'tableCodes')));
      }

      // Non-owners cannot create, update, or delete tableMappings or tableCodes
      await assertFails(
        setDoc(doc(cust, 'tableCodes', 'z1x2c3v'), {
          code: 'z1x2c3v',
          tableNumber: 1,
          tableId: '1',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(deleteDoc(doc(cust, 'tableCodes', 'hdu1v33')));
      await assertFails(
        updateDoc(doc(kitchen, 'tableMappings', '1'), { code: 'z1x2c3v', updatedAt: serverTimestamp() })
      );

      // Owner can read & list both collections
      await assertSucceeds(getDoc(doc(owner, 'tableMappings', '1')));
      await assertSucceeds(getDocs(collection(owner, 'tableMappings')));
      await assertSucceeds(getDocs(collection(owner, 'tableCodes')));
    });

    it('enforces atomic paired writes between tableMappings and tableCodes and enforces max 50 tables', async () => {
      const owner = ownerDb('owner_1');

      // Non-atomic write (tableMappings without paired tableCodes) fails
      await assertFails(
        setDoc(doc(owner, 'tableMappings', '10'), {
          tableId: '10',
          tableNumber: 10,
          code: 'q1w2e3r',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Atomic paired create for Table 10 succeeds
      const createBatch = writeBatch(owner);
      createBatch.set(doc(owner, 'tableMappings', '10'), {
        tableId: '10',
        tableNumber: 10,
        code: 'q1w2e3r',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      createBatch.set(doc(owner, 'tableCodes', 'q1w2e3r'), {
        code: 'q1w2e3r',
        tableNumber: 10,
        tableId: '10',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(createBatch.commit());

      // Table 51 exceeds MAX_TABLES (50) and is rejected in both tableMappings and settings/public
      const overMaxBatch = writeBatch(owner);
      overMaxBatch.set(doc(owner, 'tableMappings', '51'), {
        tableId: '51',
        tableNumber: 51,
        code: 'z9x8c7v',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      overMaxBatch.set(doc(owner, 'tableCodes', 'z9x8c7v'), {
        code: 'z9x8c7v',
        tableNumber: 51,
        tableId: '51',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertFails(overMaxBatch.commit());
      await assertFails(updateDoc(doc(owner, 'settings', 'public'), { numberOfTables: 51 }));

      // Owner can atomically regenerate Table 5's code and delete the old lookup doc
      const mapping5Snap = await getDoc(doc(owner, 'tableMappings', '5'));
      const existingCreatedAt = mapping5Snap.data()?.createdAt;
      const regenBatch = writeBatch(owner);
      regenBatch.delete(doc(owner, 'tableCodes', 'm8q4w6z'));
      regenBatch.set(doc(owner, 'tableMappings', '5'), {
        tableId: '5',
        tableNumber: 5,
        code: 'n2m4k6j',
        createdAt: existingCreatedAt,
        updatedAt: serverTimestamp(),
      });
      regenBatch.set(doc(owner, 'tableCodes', 'n2m4k6j'), {
        code: 'n2m4k6j',
        tableNumber: 5,
        tableId: '5',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(regenBatch.commit());

      // Non-owners cannot delete tableMappings or write web_data_reset auditLogs
      const kitchen = kitchenDb('kitchen_1');
      await assertFails(deleteDoc(doc(kitchen, 'tableMappings', '10')));
      await assertFails(
        setDoc(doc(kitchen, 'auditLogs', 'log_reset_kitchen'), {
          action: 'web_data_reset',
          actorUid: 'kitchen_1',
          targetId: 'operational_reset',
          summary: 'Attempted reset',
          createdAt: serverTimestamp(),
        })
      );

      // Owner can atomically delete tableMappings + paired tableCodes and log web_data_reset
      const resetBatch = writeBatch(owner);
      resetBatch.delete(doc(owner, 'tableCodes', 'q1w2e3r'));
      resetBatch.delete(doc(owner, 'tableMappings', '10'));
      resetBatch.set(doc(owner, 'auditLogs', 'log_reset_owner'), {
        action: 'web_data_reset',
        actorUid: 'owner_1',
        targetId: 'operational_reset',
        summary: 'Reset operational data (orders=0, stats=1)',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(resetBatch.commit());
    });
  });

  describe('8. Server-Validated Table Sessions & Epoch Reset', () => {
    it('blocks forged sessions, cross-table session reuse, expired TTL, and closed/reset history URLs', async () => {
      const cust1 = anonCustomerDb('anon_sess_1');
      const cust2 = anonCustomerDb('anon_sess_2');
      const owner = ownerDb('owner_1');
      const sessT1 = 'sess_valid_t1_1234567890';

      // Cannot create a session with mismatched tableCode -> tableId
      await assertFails(
        setDoc(doc(cust1, 'tableSessions', 'sess_mismatch_1234567890'), {
          sessionId: 'sess_mismatch_1234567890',
          tableId: '2',
          tableCode: 'hdu1v33', // belongs to Table 1
          uid: 'anon_sess_1',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );

      // Valid Table 1 session creation succeeds
      await assertSucceeds(
        setDoc(doc(cust1, 'tableSessions', sessT1), {
          sessionId: sessT1,
          tableId: '1',
          tableCode: 'hdu1v33',
          uid: 'anon_sess_1',
          epoch: 1,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
        })
      );

      // Customer cannot place an order on Table 2 using Table 1's sessionId
      const crossTableBatch = writeBatch(cust1);
      crossTableBatch.set(doc(cust1, 'orders', 'ord_cross_tbl'), {
        tableId: '2',
        uid: 'anon_sess_1',
        sessionId: sessT1,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      crossTableBatch.set(doc(cust1, 'kitchenOrders', 'ord_cross_tbl'), {
        orderId: 'ord_cross_tbl',
        tableId: '2',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertFails(crossTableBatch.commit());

      // Customer 2 cannot use Customer 1's sessionId or read Customer 1's session doc
      await assertFails(getDoc(doc(cust2, 'tableSessions', sessT1)));
      const hijackBatch = writeBatch(cust2);
      hijackBatch.set(doc(cust2, 'orders', 'ord_hijack'), {
        tableId: '1',
        uid: 'anon_sess_2',
        sessionId: sessT1,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      hijackBatch.set(doc(cust2, 'kitchenOrders', 'ord_hijack'), {
        orderId: 'ord_hijack',
        tableId: '1',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertFails(hijackBatch.commit());

      // Customer 1 places a valid order with active session
      const validOrderBatch = writeBatch(cust1);
      validOrderBatch.set(doc(cust1, 'orders', 'ord_sess_valid'), {
        tableId: '1',
        uid: 'anon_sess_1',
        sessionId: sessT1,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      validOrderBatch.set(doc(cust1, 'kitchenOrders', 'ord_sess_valid'), {
        orderId: 'ord_sess_valid',
        tableId: '1',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(validOrderBatch.commit());

      // Customer cannot mutate tableStates or reopen sessions
      await assertFails(
        setDoc(doc(cust1, 'tableStates', '1'), {
          tableId: '1',
          tableNumber: 1,
          epoch: 1,
          updatedAt: serverTimestamp(),
        })
      );

      // Owner closes/resets Table 1 session -> increments epoch & marks session closed
      await assertSucceeds(
        setDoc(doc(owner, 'tableStates', '1'), {
          tableId: '1',
          tableNumber: 1,
          epoch: 2,
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(owner, 'tableSessions', sessT1), {
          status: 'closed',
          closedAt: serverTimestamp(),
        })
      );

      // Customer cannot reopen the closed session or place new orders/checkouts/calls with it
      await assertFails(
        updateDoc(doc(cust1, 'tableSessions', sessT1), {
          status: 'active',
          closedAt: null,
        })
      );
      await assertFails(
        updateDoc(doc(cust1, 'orders', 'ord_sess_valid'), {
          billRequested: true,
          payMethod: 'counter',
        })
      );
      await assertFails(
        setDoc(doc(cust1, 'calls', 'call_after_close'), {
          tableId: '1',
          uid: 'anon_sess_1',
          sessionId: sessT1,
          done: false,
          createdAt: serverTimestamp(),
        })
      );
      const staleOrderBatch = writeBatch(cust1);
      staleOrderBatch.set(doc(cust1, 'orders', 'ord_after_close'), {
        tableId: '1',
        uid: 'anon_sess_1',
        sessionId: sessT1,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      staleOrderBatch.set(doc(cust1, 'kitchenOrders', 'ord_after_close'), {
        orderId: 'ord_after_close',
        tableId: '1',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertFails(staleOrderBatch.commit());

      // Owner can still settle the order from the closed session
      await assertSucceeds(
        updateDoc(doc(owner, 'orders', 'ord_sess_valid'), {
          status: 'paid',
          payMethod: 'counter',
          billRequested: true,
          paidAt: serverTimestamp(),
        })
      );

      // Expired session (> 6 hours old) is also rejected by rules
      const expiredSessId = 'sess_expired_ttl_1234567';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = dbOf(ctx);
        const sevenHoursAgo = Timestamp.fromMillis(Date.now() - 7 * 60 * 60 * 1000);
        await setDoc(doc(adminDb, 'tableSessions', expiredSessId), {
          sessionId: expiredSessId,
          tableId: '1',
          tableCode: 'hdu1v33',
          uid: 'anon_sess_1',
          epoch: 2,
          status: 'active',
          createdAt: sevenHoursAgo,
          closedAt: null,
          lastPaidAt: null,
        });
      });
      await assertFails(
        setDoc(doc(cust1, 'calls', 'call_expired_ttl'), {
          tableId: '1',
          uid: 'anon_sess_1',
          sessionId: expiredSessId,
          done: false,
          createdAt: serverTimestamp(),
        })
      );

      // Post-payment 10-minute inactivity countdown tests:
      // 1) Customer cannot forge lastPaidAt on session creation
      await assertFails(
        setDoc(doc(cust1, 'tableSessions', 'sess_forged_paid_123456'), {
          sessionId: 'sess_forged_paid_123456',
          tableId: '1',
          tableCode: 'hdu1v33',
          uid: 'anon_sess_1',
          epoch: 2,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
          lastPaidAt: serverTimestamp(),
        })
      );

      // 2) Active session within 10 minutes of lastPaidAt remains valid and owner can restart timer on new payment
      const activePostPaySess = 'sess_post_pay_active_12345';
      await assertSucceeds(
        setDoc(doc(cust1, 'tableSessions', activePostPaySess), {
          sessionId: activePostPaySess,
          tableId: '1',
          tableCode: 'hdu1v33',
          uid: 'anon_sess_1',
          epoch: 2,
          status: 'active',
          createdAt: serverTimestamp(),
          closedAt: null,
          lastPaidAt: null,
        })
      );
      await assertFails(
        updateDoc(doc(cust1, 'tableSessions', activePostPaySess), {
          lastPaidAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(owner, 'tableSessions', activePostPaySess), {
          lastPaidAt: serverTimestamp(),
        })
      );
      const postPayOrderBatch = writeBatch(cust1);
      postPayOrderBatch.set(doc(cust1, 'orders', 'ord_within_10m'), {
        tableId: '1',
        uid: 'anon_sess_1',
        sessionId: activePostPaySess,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      postPayOrderBatch.set(doc(cust1, 'kitchenOrders', 'ord_within_10m'), {
        orderId: 'ord_within_10m',
        tableId: '1',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(postPayOrderBatch.commit());

      // 3) Once 10 minutes elapse without a newer payment, orders, waiter calls, bill requests, and revival all fail
      const expiredPostPaySess = 'sess_post_pay_expired_1234';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = dbOf(ctx);
        const twentyMinsAgo = Timestamp.fromMillis(Date.now() - 20 * 60 * 1000);
        const elevenMinsAgo = Timestamp.fromMillis(Date.now() - 11 * 60 * 1000);
        await setDoc(doc(adminDb, 'tableSessions', expiredPostPaySess), {
          sessionId: expiredPostPaySess,
          tableId: '1',
          tableCode: 'hdu1v33',
          uid: 'anon_sess_1',
          epoch: 2,
          status: 'active',
          createdAt: twentyMinsAgo,
          closedAt: null,
          lastPaidAt: elevenMinsAgo,
        });
        await setDoc(doc(adminDb, 'orders', 'ord_expired_post_pay_bill'), {
          tableId: '1',
          uid: 'anon_sess_1',
          sessionId: expiredPostPaySess,
          items: [{ id: 'item_1', qty: 1 }],
          note: '',
          status: 'served',
          payMethod: '',
          billRequested: false,
          couponCode: '',
          createdAt: twentyMinsAgo,
          paidAt: null,
        });
      });

      await assertFails(
        setDoc(doc(cust1, 'calls', 'call_after_10m'), {
          tableId: '1',
          uid: 'anon_sess_1',
          sessionId: expiredPostPaySess,
          done: false,
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(cust1, 'orders', 'ord_expired_post_pay_bill'), {
          billRequested: true,
          payMethod: 'counter',
        })
      );
      const expiredPostPayBatch = writeBatch(cust1);
      expiredPostPayBatch.set(doc(cust1, 'orders', 'ord_after_10m'), {
        tableId: '1',
        uid: 'anon_sess_1',
        sessionId: expiredPostPaySess,
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        payMethod: '',
        billRequested: false,
        couponCode: '',
        createdAt: serverTimestamp(),
        paidAt: null,
      });
      expiredPostPayBatch.set(doc(cust1, 'kitchenOrders', 'ord_after_10m'), {
        orderId: 'ord_after_10m',
        tableId: '1',
        items: [{ id: 'item_1', qty: 1 }],
        note: '',
        status: 'new',
        createdAt: serverTimestamp(),
      });
      await assertFails(expiredPostPayBatch.commit());
      await assertFails(
        updateDoc(doc(owner, 'tableSessions', expiredPostPaySess), {
          lastPaidAt: serverTimestamp(),
        })
      );
    });
  });
});



