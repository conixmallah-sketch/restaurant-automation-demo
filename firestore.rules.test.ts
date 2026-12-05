/**
 * Security Rules Specification Verification Matrix for TableOrder
 * Documents the Dirty Dozen adversarial payloads and verifies rule invariants.
 */

export interface AdversarialPayload {
  name: string;
  collection:
    | 'staff'
    | 'menu'
    | 'orders'
    | 'kitchenOrders'
    | 'calls'
    | 'reviews'
    | 'reviewRewards'
    | 'wifiGrants'
    | 'settings'
    | 'tableMappings'
    | 'tableCodes'
    | 'tableStates'
    | 'tableSessions';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actor: 'unauthenticated' | 'customer' | 'otherCustomer' | 'kitchen' | 'owner';
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: AdversarialPayload[] = [
  {
    name: '1. Self-Assigned Owner in staff/{uid}',
    collection: 'staff',
    operation: 'create',
    actor: 'customer',
    payload: { role: 'owner' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '2. Staff Collection Enumeration',
    collection: 'staff',
    operation: 'list',
    actor: 'customer',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '3. Shadow Price Field on Order',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
      total: 1,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '4. Order Status Spoofing on Create',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'paid',
      payMethod: 'cash',
      billRequested: true,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '5. Order Identity Spoofing',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'victim_uid',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '6. Client Timestamp Forgery on Order',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '7. Empty Items Array on Order',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      items: [],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '8. Cross-Customer Order Snooping',
    collection: 'orders',
    operation: 'get',
    actor: 'otherCustomer',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '9. Post-Payment Customer Mutation',
    collection: 'orders',
    operation: 'update',
    actor: 'customer',
    payload: { billRequested: true, payMethod: 'cash' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '10. Premature Review While Order Is New',
    collection: 'reviews',
    operation: 'create',
    actor: 'customer',
    payload: {
      orderId: 'order_new_1',
      tableId: '1',
      rating: 5,
      tags: ['Tasty'],
      comment: 'Great',
      hidden: false,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '11. Customer Menu Price Tampering',
    collection: 'menu',
    operation: 'update',
    actor: 'customer',
    payload: { price: 1 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '12. Non-HTTPS Link Injection in Settings',
    collection: 'settings',
    operation: 'update',
    actor: 'owner',
    payload: { mapsLink: 'javascript:alert(1)' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '13. Unqualified Guest Reading settings/guestWifi',
    collection: 'settings',
    operation: 'get',
    actor: 'customer',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '14. Non-Owner Reading settings/ops or settings/main',
    collection: 'settings',
    operation: 'get',
    actor: 'kitchen',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '15. Writing uid or couponCode to Public reviews/{orderId}',
    collection: 'reviews',
    operation: 'create',
    actor: 'customer',
    payload: {
      orderId: 'order_served_1',
      uid: 'cust_1',
      tableId: '1',
      rating: 5,
      tags: ['Tasty'],
      comment: 'Great',
      couponCode: 'TO-1234',
      hidden: false,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '16. Kitchen Reading Confidential orders/{orderId}',
    collection: 'orders',
    operation: 'list',
    actor: 'kitchen',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '17. Kitchen Marking kitchenOrders as Paid',
    collection: 'kitchenOrders',
    operation: 'update',
    actor: 'kitchen',
    payload: { status: 'paid' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '18. Customer Listing All tableCodes Documents',
    collection: 'tableCodes',
    operation: 'list',
    actor: 'customer',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '19. Customer or Kitchen Reading tableMappings',
    collection: 'tableMappings',
    operation: 'list',
    actor: 'kitchen',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '20. Customer Mutating tableCodes/{code}',
    collection: 'tableCodes',
    operation: 'create',
    actor: 'customer',
    payload: {
      code: 'abc1234',
      tableNumber: 8,
      tableId: '8',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '21. Owner Exceeding 50 Tables in settings/public',
    collection: 'settings',
    operation: 'update',
    actor: 'owner',
    payload: { numberOfTables: 51 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '22. Forged Table Session With Mismatched Table Code',
    collection: 'tableSessions',
    operation: 'create',
    actor: 'customer',
    payload: {
      sessionId: 'sess_forged_12345678901234',
      tableId: '2',
      tableCode: 'hdu1v33',
      uid: 'cust_1',
      epoch: 1,
      status: 'active',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '23. Customer Mutating tableStates Epoch',
    collection: 'tableStates',
    operation: 'update',
    actor: 'customer',
    payload: { epoch: 1 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '24. Order With Closed or Stale-Epoch Session ID',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      sessionId: 'sess_closed_1234567890123',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '25. Cross-Table Order Using Another Table Session ID',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '2',
      uid: 'cust_1',
      sessionId: 'sess_table1_1234567890123',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '26. Customer Reopening Own Closed Table Session',
    collection: 'tableSessions',
    operation: 'update',
    actor: 'customer',
    payload: { status: 'active', closedAt: null },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '27. Customer Rating an Unpaid Served Order',
    collection: 'reviews',
    operation: 'create',
    actor: 'customer',
    payload: {
      orderId: 'order_served_unpaid_1',
      tableId: '1',
      rating: 5,
      tags: [],
      comment: 'Before payment',
      hidden: false,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '28. Customer Submitting Duplicate or Updated Review for Same Order',
    collection: 'reviews',
    operation: 'update',
    actor: 'customer',
    payload: {
      rating: 1,
      comment: 'Duplicate overwrite',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '29. Customer Forging or Resetting lastPaidAt on tableSessions',
    collection: 'tableSessions',
    operation: 'update',
    actor: 'customer',
    payload: {
      lastPaidAt: 'serverTimestamp',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    name: '30. Customer Ordering With 10-Minute Post-Payment Expired Session',
    collection: 'orders',
    operation: 'create',
    actor: 'customer',
    payload: {
      tableId: '1',
      uid: 'cust_1',
      sessionId: 'sess_post_pay_expired_1234',
      items: [{ id: 'item_1', qty: 1 }],
      note: '',
      status: 'new',
      payMethod: '',
      billRequested: false,
      couponCode: '',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
];

