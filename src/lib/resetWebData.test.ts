import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildResetScopeSummary,
  canAuthorizeResetExecution,
  describeResetScope,
  isExactResetConfirmation,
  RESET_CONFIRMATION_SENTENCE,
} from './resetWebDataPolicy';

describe('Owner Reset Web Data Guards & Scope', () => {
  it('requires exact confirmation sentence, password re-authentication, and verified owner role', () => {
    assert.equal(RESET_CONFIRMATION_SENTENCE, 'RESET ALL RESTAURANT DATA');
    assert.equal(isExactResetConfirmation('RESET ALL RESTAURANT DATA'), true);
    assert.equal(isExactResetConfirmation('reset all restaurant data'), false);
    assert.equal(isExactResetConfirmation('RESET ALL RESTAURANT DATA '), false);

    assert.equal(
      canAuthorizeResetExecution({
        isOwnerVerified: true,
        reauthenticated: false,
        confirmationInput: RESET_CONFIRMATION_SENTENCE,
        isExecuting: false,
      }),
      false
    );
    assert.equal(
      canAuthorizeResetExecution({
        isOwnerVerified: false,
        reauthenticated: true,
        confirmationInput: RESET_CONFIRMATION_SENTENCE,
        isExecuting: false,
      }),
      false
    );
    assert.equal(
      canAuthorizeResetExecution({
        isOwnerVerified: true,
        reauthenticated: true,
        confirmationInput: 'wrong',
        isExecuting: false,
      }),
      false
    );
    assert.equal(
      canAuthorizeResetExecution({
        isOwnerVerified: true,
        reauthenticated: true,
        confirmationInput: RESET_CONFIRMATION_SENTENCE,
        isExecuting: true,
      }),
      false
    );
    assert.equal(
      canAuthorizeResetExecution({
        isOwnerVerified: true,
        reauthenticated: true,
        confirmationInput: RESET_CONFIRMATION_SENTENCE,
        isExecuting: false,
      }),
      true
    );
  });

  it('excludes menu, reviews, and table QR mappings unless explicitly selected', () => {
    const defaultScope = describeResetScope({
      includeReviews: false,
      includeMenu: false,
      includeTableMappings: false,
    });
    const defaultCollections = defaultScope.flatMap((d) => d.collectionNames);
    assert.deepEqual(defaultCollections, [
      'orders',
      'kitchenOrders',
      'calls',
      'wifiGrants',
      'tableSessions',
      'dailyStats',
    ]);
    assert.equal(defaultCollections.includes('menu'), false);
    assert.equal(defaultCollections.includes('tableMappings'), false);
    assert.equal(defaultCollections.includes('staff'), false);
    assert.equal(defaultCollections.includes('settings'), false);

    const expandedSummary = buildResetScopeSummary({
      includeReviews: true,
      includeMenu: true,
      includeTableMappings: true,
    });
    assert.match(expandedSummary, /reviews/);
    assert.match(expandedSummary, /menu/);
    assert.match(expandedSummary, /tableMappings/);
  });
});
