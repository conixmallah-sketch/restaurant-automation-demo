import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { logOwnerAction } from './auditLog';
import { splitRestaurantSettings } from './settingsSplit';
import { DEFAULT_SETTINGS, type RestaurantSettings } from '../types';

export interface MigrationReport {
  settingsMigrated: boolean;
  reviewsMigrated: number;
  kitchenOrdersBackfilled: number;
}

/**
 * Non-destructive, idempotent owner migration:
 * 1. Copies legacy settings/main -> settings/public, settings/guestWifi, settings/ops (only missing docs; never deletes settings/main).
 * 2. Copies couponCode & uid from legacy reviews/* -> reviewRewards/* and strips uid/couponCode from public reviews/*.
 * 3. Backfills missing kitchenOrders/* projections for any currently unpaid orders/*.
 */
export async function runSafeOwnerMigration(): Promise<MigrationReport> {
  if (!db) {
    return { settingsMigrated: false, reviewsMigrated: 0, kitchenOrdersBackfilled: 0 };
  }

  let settingsMigrated = false;
  let reviewsMigrated = 0;
  let kitchenOrdersBackfilled = 0;

  // 1. Settings split migration (additive; preserves settings/main)
  const [legacyMainSnap, publicSnap, wifiSnap, opsSnap] = await Promise.all([
    getDoc(doc(db, 'settings', 'main')),
    getDoc(doc(db, 'settings', 'public')),
    getDoc(doc(db, 'settings', 'guestWifi')),
    getDoc(doc(db, 'settings', 'ops')),
  ]);

  if (legacyMainSnap.exists() && (!publicSnap.exists() || !wifiSnap.exists() || !opsSnap.exists())) {
    const legacyData = legacyMainSnap.data() as Partial<RestaurantSettings>;
    const merged: RestaurantSettings = {
      ...DEFAULT_SETTINGS,
      ...legacyData,
    };
    const { publicDoc, guestWifiDoc, opsDoc } = splitRestaurantSettings(merged);
    const batch = writeBatch(db);
    if (!publicSnap.exists()) {
      batch.set(doc(db, 'settings', 'public'), publicDoc);
    }
    if (!wifiSnap.exists()) {
      batch.set(doc(db, 'settings', 'guestWifi'), guestWifiDoc);
    }
    if (!opsSnap.exists()) {
      batch.set(doc(db, 'settings', 'ops'), opsDoc);
    }
    await batch.commit();
    settingsMigrated = true;
  }

  // 2. Legacy reviews -> private reviewRewards + scrub public review docs
  const reviewsSnap = await getDocs(collection(db, 'reviews'));
  const legacyReviewDocs = reviewsSnap.docs.filter((d) => {
    const data = d.data();
    return typeof data.uid === 'string' || typeof data.couponCode === 'string';
  });

  if (legacyReviewDocs.length > 0) {
    for (let i = 0; i < legacyReviewDocs.length; i += 200) {
      const chunk = legacyReviewDocs.slice(i, i + 200);
      const batch = writeBatch(db);
      await Promise.all(
        chunk.map(async (revDoc) => {
          const data = revDoc.data();
          const rewardRef = doc(db, 'reviewRewards', revDoc.id);
          const rewardSnap = await getDoc(rewardRef);
          const uidStr = typeof data.uid === 'string' ? data.uid.trim() : '';
          const couponStr = typeof data.couponCode === 'string' ? data.couponCode.trim() : '';
          const tableIdStr = String(data.tableId || '').trim();
          const orderIdStr = String(data.orderId || revDoc.id).trim();
          if (
            !rewardSnap.exists() &&
            uidStr.length >= 1 &&
            uidStr.length <= 128 &&
            couponStr.length >= 4 &&
            couponStr.length <= 24 &&
            /^[a-zA-Z0-9_-]{1,16}$/.test(tableIdStr) &&
            /^[a-zA-Z0-9_-]{1,128}$/.test(orderIdStr)
          ) {
            batch.set(rewardRef, {
              orderId: orderIdStr,
              uid: uidStr,
              tableId: tableIdStr,
              couponCode: couponStr,
              createdAt: data.createdAt ?? serverTimestamp(),
            });
          }
          const hasValidPublicFields =
            typeof data.orderId === 'string' &&
            data.orderId.length >= 1 &&
            data.orderId.length <= 128 &&
            /^[a-zA-Z0-9_-]{1,16}$/.test(tableIdStr) &&
            typeof data.rating === 'number' &&
            Number.isInteger(data.rating) &&
            data.rating >= 1 &&
            data.rating <= 5 &&
            Array.isArray(data.tags) &&
            data.tags.length <= 5 &&
            typeof data.comment === 'string' &&
            data.comment.length <= 300 &&
            typeof data.hidden === 'boolean' &&
            Boolean(data.createdAt);

          if (hasValidPublicFields) {
            batch.update(revDoc.ref, {
              uid: deleteField(),
              couponCode: deleteField(),
            });
            reviewsMigrated += 1;
          }
        })
      );
      await batch.commit();
    }
  }

  // 3. Backfill kitchenOrders projections for any active unpaid orders
  const activeOrdersSnap = await getDocs(
    query(collection(db, 'orders'), where('status', '!=', 'paid'))
  );
  if (!activeOrdersSnap.empty) {
    const missingKitchenDocs = [];
    for (const orderDoc of activeOrdersSnap.docs) {
      const data = orderDoc.data();
      const tableIdStr = String(data.tableId || '').trim();
      const rawItems = Array.isArray(data.items) ? data.items : [];
      const validItems =
        rawItems.length >= 1 &&
        rawItems.length <= 30 &&
        rawItems.every(
          (item) =>
            Boolean(item) &&
            typeof item?.id === 'string' &&
            item.id.length >= 1 &&
            item.id.length <= 128 &&
            typeof item?.qty === 'number' &&
            Number.isInteger(item.qty) &&
            item.qty >= 1 &&
            item.qty <= 20
        );
      const validStatus =
        data.status === 'new' ||
        data.status === 'preparing' ||
        data.status === 'ready' ||
        data.status === 'served';
      if (!/^([1-9]|[1-4][0-9]|50)$/.test(tableIdStr) || !validItems || !validStatus) {
        continue;
      }
      const kSnap = await getDoc(doc(db, 'kitchenOrders', orderDoc.id));
      if (!kSnap.exists()) {
        missingKitchenDocs.push(orderDoc);
      }
    }
    for (let i = 0; i < missingKitchenDocs.length; i += 400) {
      const chunk = missingKitchenDocs.slice(i, i + 400);
      const batch = writeBatch(db);
      chunk.forEach((orderDoc) => {
        const data = orderDoc.data();
        batch.set(doc(db, 'kitchenOrders', orderDoc.id), {
          orderId: orderDoc.id,
          tableId: String(data.tableId || '').trim(),
          items: (data.items as { id: string; qty: number }[]).slice(0, 30),
          note: String(data.note || '').slice(0, 300),
          status: data.status || 'new',
          createdAt: data.createdAt ?? serverTimestamp(),
        });
        kitchenOrdersBackfilled += 1;
      });
      await batch.commit();
    }
  }

  if (settingsMigrated || reviewsMigrated > 0 || kitchenOrdersBackfilled > 0) {
    void logOwnerAction(
      'data_migrated',
      'system',
      `Migrated settings=${settingsMigrated}, reviews=${reviewsMigrated}, kitchenOrders=${kitchenOrdersBackfilled}`
    );
  }

  return {
    settingsMigrated,
    reviewsMigrated,
    kitchenOrdersBackfilled,
  };
}
