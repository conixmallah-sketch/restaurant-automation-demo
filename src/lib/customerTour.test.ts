import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerTourSteps,
  computeTooltipPosition,
  CUSTOMER_TOUR_STORAGE_KEY,
  hasCompletedCustomerTour,
  markCustomerTourCompleted,
  resetCustomerTourCompletion,
} from './customerTour';

describe('Customer Onboarding Tour Helpers', () => {
  it('builds real-feature tour steps dynamically based on cart and bill state', () => {
    const emptyCartSteps = buildCustomerTourSteps({
      hasAvailableMenuItem: true,
      hasCartItems: false,
      isViewingOrderHistory: false,
      hasRequestBillButton: false,
      hasLiveOrdersSection: true,
      tableId: '4',
    });

    const idsEmpty = emptyCartSteps.map((s) => s.id);
    assert.deepEqual(idsEmpty, [
      'menu',
      'add-to-cart',
      'cart',
      'menu-trigger',
      'order-history',
      'call-waiter',
      'request-bill',
    ]);
    assert.equal(emptyCartSteps.find((s) => s.id === 'cart')?.targetSelector, null);
    assert.equal(
      emptyCartSteps.find((s) => s.id === 'call-waiter')?.allowTargetClick,
      false
    );

    const activeOrderSteps = buildCustomerTourSteps({
      hasAvailableMenuItem: true,
      hasCartItems: true,
      isViewingOrderHistory: false,
      hasRequestBillButton: true,
      hasLiveOrdersSection: true,
      tableId: '4',
    });

    const idsActive = activeOrderSteps.map((s) => s.id);
    assert.deepEqual(idsActive, [
      'menu',
      'add-to-cart',
      'cart',
      'checkout',
      'menu-trigger',
      'order-history',
      'call-waiter',
      'request-bill',
    ]);
    assert.equal(
      activeOrderSteps.find((s) => s.id === 'checkout')?.allowTargetClick,
      false
    );
    assert.equal(
      activeOrderSteps.find((s) => s.id === 'request-bill')?.targetSelector,
      '[data-tour="request-bill-btn"]'
    );
    assert.equal(
      activeOrderSteps.find((s) => s.id === 'request-bill')?.allowTargetClick,
      false
    );
  });

  it('positions tooltips cleanly inside mobile and desktop viewports without clipping', () => {
    // Bottom floating cart bar on a 375x667 mobile screen -> flips above
    const mobileBottomPos = computeTooltipPosition({
      targetRect: { top: 595, left: 16, width: 343, height: 54 },
      tooltipWidth: 320,
      tooltipHeight: 160,
      viewportWidth: 375,
      viewportHeight: 667,
      preferredPlacement: 'bottom',
    });
    assert.equal(mobileBottomPos.placement, 'top');
    assert.ok(mobileBottomPos.top >= 12);
    assert.ok(mobileBottomPos.top + 160 < 595);
    assert.ok(mobileBottomPos.left >= 12);
    assert.ok(mobileBottomPos.left + 320 <= 375 - 12);

    // Top-right Call Waiter button on mobile -> clamps horizontally inside screen
    const mobileTopRightPos = computeTooltipPosition({
      targetRect: { top: 14, left: 260, width: 96, height: 38 },
      tooltipWidth: 320,
      tooltipHeight: 150,
      viewportWidth: 375,
      viewportHeight: 667,
      preferredPlacement: 'bottom',
    });
    assert.equal(mobileTopRightPos.placement, 'bottom');
    assert.ok(mobileTopRightPos.top > 52);
    assert.ok(mobileTopRightPos.left + 320 <= 375 - 12);
    assert.ok(mobileTopRightPos.left >= 12);

    // Desktop fallback when target isn't mounted -> centered
    const centered = computeTooltipPosition({
      targetRect: null,
      tooltipWidth: 320,
      tooltipHeight: 160,
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    assert.equal(centered.placement, 'center');
    assert.equal(centered.left, 480);
    assert.equal(centered.top, 320);
  });

  it('handles storage completion helpers safely in non-browser environments', () => {
    assert.equal(CUSTOMER_TOUR_STORAGE_KEY, 'tableorder_onboarding_completed_v1');
    assert.equal(hasCompletedCustomerTour(), false);
    assert.doesNotThrow(() => markCustomerTourCompleted());
    assert.doesNotThrow(() => resetCustomerTourCompletion());
  });
});
