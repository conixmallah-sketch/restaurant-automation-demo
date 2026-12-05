# Security Summary

**Reviewed Files**: 26
**Issues Resolved**: 12

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Table Number Bounds on Orders & Calls | `firestore.rules` | 26, 467, 492, 552, 597 | Any alphanumeric `tableId` (up to 16 chars, e.g., `"999"` or `"hacked"`) was accepted when creating orders, waiter calls, or WiFi grants, bypassing the configured floor count (`1..numberOfTables`). | High | Fixed | Added `isActiveConfiguredTableId(tableId)` validating numeric `1..50` and `int(tableId) <= settings/public.data.numberOfTables` on customer `orders`, `kitchenOrders`, `calls`, and `wifiGrants` writes, plus `1..50` checks on reviews and review rewards. |
| Browser Storage Crash Guard | `src/pages/CustomerPage.tsx` | 290, 324, 999, 1092, 1149 | Direct `localStorage` calls (including inside render `useMemo`) threw uncaught `SecurityError` exceptions in restricted WebViews and private browsing modes. | High | Fixed | Added `safeStorageGet`, `safeStorageSet`, and `safeStorageRemove` (`try/catch` + window guards) in `src/lib/utils.ts` and replaced direct `localStorage` calls in `CustomerPage.tsx`. |
| Array-Wide Item & Quantity Integrity | `src/lib/utils.ts`, `src/lib/migration.ts`, `src/pages/KitchenPage.tsx`, `src/components/admin/AdminLiveTab.tsx` | 91, 143, 549, 462 | Firestore security rules can only validate index `0` of `items[]`, allowing crafted SDK calls to insert malformed trailing items, negative/NaN quantities, or non-existent dish IDs; backfill migration also checked only `items[0]`. | Medium | Fixed | Added `inspectOrderItems()` and `clampOrderQuantity()` in `src/lib/utils.ts`, hardened `computeOrderTotal()`, enforced full-array validation in `src/lib/migration.ts`, and surfaced `"Check this order"` warnings in Kitchen and Admin Live views. |
| Kitchen Real-Time Listener Churn | `src/pages/KitchenPage.tsx` | 208 | Including `soundEnabled` and `soundUnlocked` in the `kitchenOrders` `onSnapshot` dependency array caused the Firestore listener to tear down and re-subscribe whenever sound alerts were muted or enabled. | Medium | Fixed | Stored sound flags in `soundEnabledRef` and `soundUnlockedRef` and removed them from the effect dependency array. |
| Admin Midnight Sales Refresh | `src/pages/AdminPage.tsx` | 546, 585 | Today's paid orders query ran only on `activeOrders.length` changes, missing midnight day rollovers and same-count replacement updates. | Medium | Fixed | Added `todayDateKey` (derived from synced `nowMs`) and `statsRevision` to the query effect dependencies and used synced clock timestamps consistently. |
| Double-Undo Stats Corruption Race | `src/pages/AdminPage.tsx` | 948, 1387 | `PaymentUndoSnackbar` received hardcoded `undoBusy={false}` with no lock guard, allowing rapid double-clicks to issue duplicate negative increments on `dailyStats`. | Medium | Fixed | Added `undoBusy` state and `undoLockRef` lock guard wired into `PaymentUndoSnackbar`. |
| Stale Alert Refs After Data Reset | `src/pages/AdminPage.tsx` | 1278 | `onResetComplete` cleared React state arrays but left `localDueMapRef`, `knownOrderIdsRef`, `knownCallIdsRef`, and alert signature refs populated with pre-reset IDs. | Medium | Fixed | Cleared all ref maps/sets and alert states inside `onResetComplete`. |
| Impure Timestamp in Feed Memo & Orphaned Tables | `src/components/admin/AdminLiveTab.tsx` | 99, 527 | `useMemo` invoked `Date.now()` directly without tracking pending server timestamps, and orders on table numbers higher than a newly reduced `numberOfTables` were hidden from the floor grid. | Medium | Fixed | Replaced `Date.now()` with a deterministic `feedFallbackMs` dependency and added a subtle warning strip with drawer shortcuts whenever active orders or calls sit above `settings.numberOfTables`. |
| SVG File Upload Acceptance | `src/components/admin/AdminMenuTab.tsx`, `src/lib/utils.ts` | 469, 359, 421 | Menu photo `<input>` used `accept="image/*"` and image compressors only checked `image/`, permitting SVG selection. | Low | Fixed | Restricted `<input accept>` to `image/png,image/jpeg,image/webp` and explicitly blocked `image/svg+xml` in `compressMenuPhotoFile` and `compressLogoFile`. |
| Unvalidated Logo URL in Canvas Export | `src/components/admin/AdminTablesQRTab.tsx` | 223 | `handleDownloadPng` passed `settings.logoDataUrl` straight to `Image.src` without checking `isValidImageSrc()`. | Low | Fixed | Guarded canvas image loading with `isValidImageSrc(settings.logoDataUrl)`. |
| Unhandled Clipboard & Install Prompt Promises | `src/pages/CustomerPage.tsx`, `src/components/customer/OrderReviewModal.tsx`, `src/components/staff/StaffAccessGate.tsx`, `src/components/admin/AdminTablesQRTab.tsx`, `src/hooks/usePWAInstall.ts` | 2041, 132, 229, 199, 43 | Unhandled `navigator.clipboard.writeText()` and `deferredPrompt.prompt()` promises caused uncaught rejections and false `"Copied"` feedback when permission was denied. | Low | Fixed | Chained `.then()/.catch()` on clipboard writes so `"Copied"` only appears on success, and wrapped PWA `prompt()` in `try/catch`. |
| Raw Error Text, Mobile Focus Zoom & Unused Packages | `src/components/admin/ResetWebDataModal.tsx`, `src/components/admin/AdminSalesTab.tsx`, `src/pages/KitchenPage.tsx`, `package.json` | 145, 350, 715, 16 | Fallback re-auth errors exposed raw SDK strings, `<16px` inputs triggered iOS Safari zoom on focus, and 5 unused backend/AI packages (`@google/genai`, `dotenv`, `express`, `@types/express`, `autoprefixer`) remained in `package.json`. | Low | Fixed | Replaced raw `err.message` fallback with a safe message, updated inputs to `text-base`, and removed unused dependencies from `package.json`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Staff Role Elevation | `firestore.rules` | `/staff/{uid}` permits `get` only by matching `request.auth.uid`; all `list`, `create`, `update`, and `delete` operations are denied from clients. |
| Kitchen Price & PII Isolation | `firestore.rules` | Kitchen accounts are completely blocked from `/orders`, `/reviewRewards`, `/wifiGrants`, `/settings/guestWifi`, `/settings/ops`, `/dailyStats`, and `/auditLogs`; kitchen reads/updates are scoped to unpaid `/kitchenOrders` with forward-only status transitions. |
| Cross-Customer Order Isolation | `firestore.rules` | `/orders` `get`/`list` require `existing().uid == request.auth.uid || isOwner()`; customer updates are restricted to setting `billRequested: true` and `payMethod` on unpaid orders they own. |
| Table Code Enumeration Prevention | `firestore.rules` | `/tableMappings` is owner-only; `/tableCodes/{code}` allows single-document `get` only by exact 7-char lowercase alphanumeric code (`^[a-z0-9]{7}$`) while blocking `list` and client writes. |
| WiFi Password Gating | `firestore.rules` | `settings/guestWifi` is readable only by the owner or a signed-in customer whose `/wifiGrants/{uid}` references an active unpaid order belonging to their UID. |
| Destructive Data Reset Protection | `src/components/admin/ResetWebDataModal.tsx` | Requires owner role verification, live Firebase password re-authentication via `reauthenticateWithCredential`, and exact typing of `RESET ALL RESTAURANT DATA`; preserves staff roles, menu, settings, and `dailyStats`. |

## PoC Verification

### Out-of-Range & Forged Table Number Injection (`orders`, `calls`, `wifiGrants`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Bounds Validation on Table Identifier |
| Impact | High |
| Affected File | `firestore.rules:26-32`, `firestore.rules:492`, `firestore.rules:597` |
| Test Scenario | An authenticated anonymous customer calls the Firestore SDK directly with `tableId: "99"` (above configured `numberOfTables: 12`) or `tableId: "hacked"` to create ghost orders or flood waiter calls. |

#### How It Was Fixed
Added `isActiveConfiguredTableId(tableId)` to `firestore.rules` and enforced it on `orders`, `kitchenOrders` (customer creation), `calls`, and `wifiGrants` writes, ensuring `tableId` matches `^([1-9]|[1-4][0-9]|50)$` and `int(tableId) <= settings/public.data.numberOfTables`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Direct SDK `writeBatch` / `setDoc` arrives at `orders/{orderId}` or `calls/{callId}` with `tableId: "99"` (when `numberOfTables` is `12`) or `tableId: "hacked"`. | Request enters Firestore rules evaluation |
| 2 | `allow create` evaluates `isActiveConfiguredTableId(incoming().tableId)` at `firestore.rules:26-32`. | `"hacked"` fails regex `^([1-9]|[1-4][0-9]|50)$`; `"99"` fails `int("99") <= 12` |
| 3 | Firestore rejects the write before commit (`firestore.rules.emulator.test.ts:448-478`). | **Handled Safely (PERMISSION_DENIED)** |

#### Conclusion
**Fix Verified** - Customers cannot create orders, waiter calls, or WiFi grants for non-numeric or unconfigured table numbers outside `1..settings.public.numberOfTables`.

---

### Uncaught `localStorage` Crash in Restricted Browsers

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unhandled Storage Exception During Render |
| Impact | High |
| Affected File | `src/pages/CustomerPage.tsx:290-296`, `src/lib/utils.ts:17-42` |
| Test Scenario | A customer opens a table QR link in an embedded social/QR in-app browser with `window.localStorage` access disabled, triggering a `SecurityError` on `localStorage.getItem(...)`. |

#### How It Was Fixed
Created `safeStorageGet`, `safeStorageSet`, and `safeStorageRemove` in `src/lib/utils.ts` wrapped in `try/catch` blocks and replaced all direct `localStorage` calls in `src/pages/CustomerPage.tsx`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Customer lands on `/?table=hdu1v33` in a storage-restricted WebView; `CustomerPage` computes cooldown timers inside `useMemo`. | `safeStorageGet(...)` is invoked |
| 2 | `window.localStorage.getItem` throws `SecurityError` inside `src/lib/utils.ts:17-24`. | Exception caught; returns `null` cleanly |
| 3 | Cooldown defaults to `0` (`src/pages/CustomerPage.tsx:289-299`) and menu/ordering UI remains interactive. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Restricted storage browsers no longer crash `CustomerPage` during render or order placement.

---

### Tampered Trailing Order Items & Double-Undo Stats Drift

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Full-Array Inspection & Concurrent Action Lock |
| Impact | Medium |
| Affected File | `src/lib/utils.ts:93-174`, `src/pages/AdminPage.tsx:948-1020`, `src/lib/migration.ts:146-162` |
| Test Scenario | Crafted `items[1]` with `qty: 500` or unknown dish ID bypasses single-index rule checks, or owner taps Undo twice rapidly before batch commit. |

#### How It Was Fixed
Added `inspectOrderItems()` and `clampOrderQuantity()` to `src/lib/utils.ts` (verified by `src/lib/securityAudit.test.ts`), enforced `.every()` in `src/lib/migration.ts`, surfaced `"Check this order"` warnings in Kitchen and Admin UIs, and guarded `handleUndoPayment` with `undoLockRef` + `undoBusy`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Crafted order containing `[{ id: 'dish_1', qty: 1 }, { id: 'dish_1', qty: 500 }]` enters `computeOrderTotal` and `inspectOrderItems`. | `clampOrderQuantity(500)` caps calculation at `20`; `inspectOrderItems` flags `"Unusual item quantity"` |
| 2 | Kitchen and Admin Live views render `"Check this order"` alert banner on the card. | Staff immediately warned |
| 3 | Owner clicks Undo payment twice rapidly; second click hits `if (undoLockRef.current) return` (`src/pages/AdminPage.tsx:948`). | **Handled Safely (Single batch & single stats reversal)** |

#### Conclusion
**Fix Verified** - Anomalous trailing items are safely clamped and flagged to staff, and rapid Undo clicks cannot corrupt `dailyStats`.
