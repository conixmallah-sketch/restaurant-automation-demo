import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../firebase';
import { sanitizeText } from './utils';

export type OwnerAuditAction =
  | 'payment_received'
  | 'payment_undone'
  | 'table_cleared'
  | 'table_session_closed'
  | 'order_status_updated'
  | 'order_deleted'
  | 'menu_item_created'
  | 'menu_item_updated'
  | 'menu_item_deleted'
  | 'menu_availability_toggled'
  | 'menu_demo_seeded'
  | 'review_visibility_changed'
  | 'review_deleted'
  | 'settings_updated'
  | 'cleanup_completed'
  | 'data_migrated'
  | 'table_codes_generated'
  | 'table_code_regenerated'
  | 'web_data_reset';

/**
 * Records non-sensitive owner operational events to Firestore `auditLogs`.
 * Never stores secrets, passwords, WiFi credentials, tokens, emails, or image blobs.
 * Silently no-ops if auditLogs rules are not deployed yet or network is unavailable.
 */
export async function logOwnerAction(
  action: OwnerAuditAction,
  targetId: string,
  summary: string
): Promise<void> {
  if (!isFirebaseConfigured || !db || !auth?.currentUser) return;
  const actorUid = auth.currentUser.uid;
  if (!actorUid || auth.currentUser.isAnonymous) return;

  const safeTarget = sanitizeText(targetId || 'system', 128) || 'system';
  const safeSummary = sanitizeText(summary, 240);

  try {
    await addDoc(collection(db, 'auditLogs'), {
      action,
      actorUid,
      targetId: safeTarget,
      summary: safeSummary,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit trail: never interrupt or fail primary owner workflows
  }
}
