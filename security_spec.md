# Security Specification — TableOrder

## 1. Data Invariants
1. **Staff Privilege Isolation**: No client may create, update, or delete `/staff/{uid}` documents. A signed-in user may only read their own `/staff/{uid}` document.
2. **Server-Side Price Integrity**: Orders never store prices or totals. Clients submit only `{ id, qty }` pairs (`1..30` items, `1..20` qty each) and totals are computed from `/menu/{id}` at render time.
3. **Order Lifecycle & Ownership**: Customers may create orders only with `uid == request.auth.uid`, `status == "new"`, `billRequested == false`, `payMethod == ""`, and `createdAt == request.time`. Customers may only read their own orders and only update `billRequested` and `payMethod` on unpaid orders.
4. **Verified One-to-One Post-Payment Reviews**: A review document at `/reviews/{orderId}` (and matching `/reviewRewards/{orderId}`) can only be created once per order by the `uid` that owns `/orders/{orderId}` after that order has strictly reached `status == "paid"`, with `hidden == false`, `rating` integer `1..5`, `comment <= 300`, and `createdAt == request.time`. Customers cannot update, delete, or submit duplicate reviews for the same `orderId`.
5. **Public vs. Hidden Reviews**: Unauthenticated or customer queries can only read reviews where `hidden == false` (plus a signed-in customer may `get` their own order's `/reviews/{orderId}`). Only owners can toggle `hidden` or delete reviews.
6. **Random Table Code Lookup & Enumeration Protection**: Each configured table (`1..50`) is persistently mapped 1:1 to a unique random 7-character alphanumeric code stored in `/tableMappings/{tableId}` (owner-only) and `/tableCodes/{code}`. Customers can only `get` a specific `/tableCodes/{code}` document matching the scanned QR URL (`/?table=<code>`), while `list` and all writes on `/tableCodes` and `/tableMappings` remain strictly owner-only.
7. **Server-Validated Table Sessions & Epoch Reset**: Every visit must establish a server-tracked `/tableSessions/{sessionId}` bound to `request.auth.uid`, a verified `tableCodes/{tableCode} -> tableId`, the current `tableStates/{tableId}.epoch`, `status == "active"`, and server `createdAt` (6-hour max TTL). Creating an order, requesting a bill/checkout (`billRequested`), or creating a waiter call requires `isValidActiveSession(...)` against `/tableSessions` and `/tableStates`. When the owner closes/resets a table session or clears the table, `/tableStates/{tableId}.epoch` increments monotonically and active sessions are marked `"closed"`, immediately invalidating all previous sessions and old browser history links.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Self-Assigned Owner**: Client writes `{ role: "owner" }` to `/staff/{ownUid}`.
2. **Staff Enumeration**: Non-owner reads `/staff/{otherUid}` or lists `/staff`.
3. **Price Tampering / Shadow Field on Order**: Customer creates order with extra `total: 1` or `price: 0` key.
4. **Order Status Spoofing**: Customer creates order with `status: "paid"` or updates own order `status` to `"ready"`.
5. **Identity Spoofing on Order**: Customer creates order with `uid: "other_user_uid"`.
6. **Timestamp Forgery**: Customer creates order with client-supplied `createdAt` instead of server timestamp.
7. **Oversized Order Cart**: Customer creates order with `items.size() == 31` or empty `items: []`.
8. **Cross-Customer Order Snooping**: Customer A queries or reads Customer B's order.
9. **Post-Payment Customer Mutation**: Customer updates `billRequested` on an order where `status == "paid"`.
10. **Premature / Unpaid / Duplicate Review**: Customer creates `/reviews/{orderId}` while order `status != "paid"` (including `"new"` or `"served"`), attempts to overwrite/update an existing `/reviews/{orderId}`, rates another customer's paid order, or sets `hidden: true`.
11. **Customer Menu Tampering**: Non-owner attempts to update `/menu/{id}` price to `1`.
12. **Insecure Link / Giant Payload on Settings**: Non-owner writes `/settings/public` or `/settings/ops`, owner writes `numberOfTables: 51`, or owner writes non-HTTPS URL / oversized string.
13. **Table Code Enumeration**: Customer, kitchen, or unauthenticated user attempts `list` on `/tableCodes` or `/tableMappings`.
14. **Non-Owner Table Mapping Tampering**: Customer or kitchen attempts to create, modify, or delete `/tableMappings/{tableId}` or `/tableCodes/{code}`.
15. **Cross-Table Session Creation / Spoofing**: Customer creates `/tableSessions/{sessionId}` with mismatched `tableCode` and `tableId`, wrong `epoch`, or another user's `uid`.
16. **Closed or Reset Session Order / Checkout**: Customer creates an order, creates a waiter call, or requests a bill using a closed or stale-epoch `sessionId` from old browser history.
17. **Cross-Table / Cross-Customer Session Reuse**: Customer submits an order on Table 2 referencing Table 1's active `sessionId`, or uses another customer's `sessionId`.
18. **Customer Reopening Closed Session or Forging `lastPaidAt`**: Customer updates `/tableSessions/{sessionId}` back to `status: "active"`, sets `lastPaidAt`, or mutates `/tableStates/{tableId}`.
19. **Order Creation Without Active Session**: Customer attempts to create `/orders/{orderId}` without a server-validated `sessionId`.
20. **Post-Payment Inactivity Expired Session Actions & Revival**: Customer attempts to place an order, call a waiter, or request a bill after `lastPaidAt + 10m` has elapsed, or owner/webhook attempts to revive an already expired/closed session by updating `lastPaidAt`.
