export const RESET_CONFIRMATION_SENTENCE = 'RESET ALL RESTAURANT DATA' as const;

export interface ResetScopeOptions {
  includeReviews: boolean;
  includeMenu: boolean;
  includeTableMappings: boolean;
}

export interface ResetScopeDescriptor {
  id: string;
  label: string;
  collectionNames: string[];
  mode: 'delete' | 'zero';
  optional: boolean;
}

export function isExactResetConfirmation(input: string): boolean {
  return input === RESET_CONFIRMATION_SENTENCE;
}

export function canAuthorizeResetExecution(params: {
  isOwnerVerified: boolean;
  reauthenticated: boolean;
  confirmationInput: string;
  isExecuting: boolean;
}): boolean {
  return (
    params.isOwnerVerified &&
    params.reauthenticated &&
    isExactResetConfirmation(params.confirmationInput) &&
    !params.isExecuting
  );
}

export function describeResetScope(options: ResetScopeOptions): ResetScopeDescriptor[] {
  const list: ResetScopeDescriptor[] = [
    {
      id: 'orders',
      label: 'Customer orders, order history & bill requests',
      collectionNames: ['orders'],
      mode: 'delete',
      optional: false,
    },
    {
      id: 'kitchenOrders',
      label: 'Kitchen ticket projections',
      collectionNames: ['kitchenOrders'],
      mode: 'delete',
      optional: false,
    },
    {
      id: 'calls',
      label: 'Waiter call requests',
      collectionNames: ['calls'],
      mode: 'delete',
      optional: false,
    },
    {
      id: 'wifiGrants',
      label: 'Temporary guest WiFi session grants',
      collectionNames: ['wifiGrants'],
      mode: 'delete',
      optional: false,
    },
    {
      id: 'tableSessions',
      label: 'Active & past customer table sessions',
      collectionNames: ['tableSessions'],
      mode: 'delete',
      optional: false,
    },
    {
      id: 'dailyStats',
      label: 'Sales & dashboard daily statistics (counters reset to 0)',
      collectionNames: ['dailyStats'],
      mode: 'zero',
      optional: false,
    },
  ];

  if (options.includeReviews) {
    list.push({
      id: 'reviews',
      label: 'Guest reviews & private reward coupons',
      collectionNames: ['reviews', 'reviewRewards'],
      mode: 'delete',
      optional: true,
    });
  }
  if (options.includeMenu) {
    list.push({
      id: 'menu',
      label: 'Menu catalog items',
      collectionNames: ['menu'],
      mode: 'delete',
      optional: true,
    });
  }
  if (options.includeTableMappings) {
    list.push({
      id: 'tableMappings',
      label: 'Table QR code mappings & lookup codes',
      collectionNames: ['tableMappings', 'tableCodes'],
      mode: 'delete',
      optional: true,
    });
  }

  return list;
}

export function buildResetScopeSummary(options: ResetScopeOptions): string {
  const parts = ['orders', 'kitchenOrders', 'calls', 'wifiGrants', 'tableSessions', 'dailyStats(zeroed)'];
  if (options.includeReviews) parts.push('reviews', 'reviewRewards');
  if (options.includeMenu) parts.push('menu');
  if (options.includeTableMappings) parts.push('tableMappings', 'tableCodes');
  return parts.join(', ');
}
