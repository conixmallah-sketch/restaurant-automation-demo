import { safeStorageGet, safeStorageRemove, safeStorageSet } from './utils';

export const CUSTOMER_TOUR_STORAGE_KEY = 'tableorder_onboarding_completed_v1';

export type CustomerTourStepId =
  | 'menu'
  | 'add-to-cart'
  | 'cart'
  | 'checkout'
  | 'menu-trigger'
  | 'order-history'
  | 'call-waiter'
  | 'request-bill';

export interface CustomerTourStepConfig {
  id: CustomerTourStepId;
  title: string;
  description: string;
  targetSelector: string | null;
  allowTargetClick: boolean;
  protectedActionHint?: string;
  preferredPlacement?: 'top' | 'bottom';
  /** Optional interactive instruction shown softly when clicking target advances the tour. */
  interactionHint?: string;
}

export interface BuildCustomerTourStepsOptions {
  hasAvailableMenuItem: boolean;
  hasCartItems: boolean;
  isViewingOrderHistory: boolean;
  hasRequestBillButton: boolean;
  hasLiveOrdersSection: boolean;
  tableId?: string;
}

export function hasCompletedCustomerTour(): boolean {
  return safeStorageGet(CUSTOMER_TOUR_STORAGE_KEY) === '1';
}

export function markCustomerTourCompleted(): void {
  safeStorageSet(CUSTOMER_TOUR_STORAGE_KEY, '1');
}

export function resetCustomerTourCompletion(): void {
  safeStorageRemove(CUSTOMER_TOUR_STORAGE_KEY);
}

/**
 * Builds the step sequence dynamically using only elements and flows
 * that genuinely exist on the customer website.
 */
export function buildCustomerTourSteps(
  opts: BuildCustomerTourStepsOptions
): CustomerTourStepConfig[] {
  const tableLabel = opts.tableId ? `Table ${opts.tableId}` : 'your table';

  const steps: CustomerTourStepConfig[] = [
    {
      id: 'menu',
      title: 'Browse the menu',
      description:
        'Search dishes, switch categories, or filter Veg, Non-veg, and Bestseller items. Tap any dish to view spice level and prep time.',
      targetSelector: '[data-tour="menu-browse"]',
      allowTargetClick: true,
      preferredPlacement: 'bottom',
    },
  ];

  if (opts.hasAvailableMenuItem) {
    steps.push({
      id: 'add-to-cart',
      title: 'Add items to cart',
      description:
        'Tap Add on any dish to include it in your order. You can adjust quantities anytime before sending to the kitchen.',
      targetSelector: '[data-tour="add-to-cart"]',
      allowTargetClick: true,
      preferredPlacement: 'top',
      interactionHint: 'Try tapping Add, or press Next to continue.',
    });
  }

  steps.push({
    id: 'cart',
    title: 'Review your cart',
    description: opts.hasCartItems
      ? 'Your selected dishes live in this Cart bar at the bottom. Tap it to review quantities, add a kitchen note, or open checkout.'
      : 'As soon as you add a dish, a Cart bar appears at the bottom so you can review quantities, add kitchen notes, and open checkout.',
    targetSelector: opts.hasCartItems ? '[data-tour="cart-bar"]' : null,
    allowTargetClick: opts.hasCartItems,
    preferredPlacement: 'top',
    interactionHint: opts.hasCartItems
      ? 'Tap the Cart bar or press Next to preview checkout.'
      : undefined,
  });

  if (opts.hasCartItems) {
    steps.push({
      id: 'checkout',
      title: 'Checkout & place order',
      description:
        'Review your estimated bill, add a kitchen note or coupon code, and tap Place order to send your order to the kitchen. No online payment is required here.',
      targetSelector: '[data-tour="checkout-button"]',
      allowTargetClick: false,
      protectedActionHint: 'Order placement is paused during the guide. Press Next to continue.',
      preferredPlacement: 'top',
    });
  }

  steps.push({
    id: 'menu-trigger',
    title: 'Quick navigation menu',
    description:
      'Tap the menu button (☰) anytime to switch between Live Orders & Menu, Order History, or replay this guide.',
    targetSelector: '[data-tour="nav-menu-trigger"]',
    allowTargetClick: true,
    preferredPlacement: 'bottom',
    interactionHint: 'Tap ☰ or press Next to open the menu.',
  });

  steps.push({
    id: 'order-history',
    title: opts.isViewingOrderHistory ? 'Order History view' : 'Order History',
    description: opts.isViewingOrderHistory
      ? 'Your completed and paid orders from this table appear here newest first, along with receipts and meal rating options.'
      : 'Tap Order History here to view previous paid orders, itemized bills, and leave meal feedback.',
    targetSelector: opts.isViewingOrderHistory
      ? '[data-tour="order-history-panel"]'
      : '[data-tour="order-history-menuitem"]',
    allowTargetClick: !opts.isViewingOrderHistory,
    preferredPlacement: 'bottom',
    interactionHint: opts.isViewingOrderHistory
      ? undefined
      : 'Tap Order History to open it, or press Next.',
  });

  steps.push({
    id: 'call-waiter',
    title: 'Call waiter',
    description: `Need water, cutlery, or help at ${tableLabel}? Tap Call waiter to notify our floor team right away.`,
    targetSelector: '[data-tour="call-waiter-btn"]',
    allowTargetClick: false,
    protectedActionHint: 'Waiter call is paused during the guide. Press Next to continue.',
    preferredPlacement: 'bottom',
  });

  if (opts.hasRequestBillButton) {
    steps.push({
      id: 'request-bill',
      title: 'Request your bill',
      description:
        'Ready to finish dining? Tap Request bill on your active order to choose Pay at counter or Cash at table.',
      targetSelector: '[data-tour="request-bill-btn"]',
      allowTargetClick: false,
      protectedActionHint: 'Bill request is paused during the guide. Press Done to finish.',
      preferredPlacement: 'top',
    });
  } else if (opts.hasLiveOrdersSection) {
    steps.push({
      id: 'request-bill',
      title: 'Live status & request bill',
      description:
        'Once you place an order, live preparation updates and the Request bill button appear right here so you can choose Pay at counter or Cash at table.',
      targetSelector: '[data-tour="live-orders-section"]',
      allowTargetClick: false,
      preferredPlacement: 'bottom',
    });
  }

  return steps;
}

export interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface TooltipPosition {
  top: number;
  left: number;
  placement: 'top' | 'bottom' | 'center';
}

/**
 * Computes non-overlapping, viewport-clamped floating tooltip coordinates
 * so tooltips cleanly reposition on both mobile and desktop screens.
 */
export function computeTooltipPosition(params: {
  targetRect: RectBox | null;
  tooltipWidth: number;
  tooltipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  preferredPlacement?: 'top' | 'bottom';
  spotlightPadding?: number;
  gap?: number;
  margin?: number;
}): TooltipPosition {
  const margin = params.margin ?? 12;
  const gap = params.gap ?? 12;
  const pad = params.spotlightPadding ?? 6;
  const maxWidth = Math.max(200, params.viewportWidth - margin * 2);
  const w = Math.min(params.tooltipWidth, maxWidth);
  const h = Math.min(params.tooltipHeight, Math.max(120, params.viewportHeight - margin * 2));

  if (!params.targetRect || params.targetRect.width <= 0 || params.targetRect.height <= 0) {
    return {
      top: Math.max(margin, Math.round((params.viewportHeight - h) / 2)),
      left: Math.max(margin, Math.round((params.viewportWidth - w) / 2)),
      placement: 'center',
    };
  }

  const r = params.targetRect;
  const sTop = Math.max(0, r.top - pad);
  const sBottom = Math.min(params.viewportHeight, r.top + r.height + pad);
  const sCenterX = r.left + r.width / 2;

  const spaceAbove = sTop - margin;
  const spaceBelow = params.viewportHeight - margin - sBottom;
  const needed = h + gap;

  let placement: 'top' | 'bottom';
  if (params.preferredPlacement === 'top' && spaceAbove >= needed) {
    placement = 'top';
  } else if (params.preferredPlacement === 'bottom' && spaceBelow >= needed) {
    placement = 'bottom';
  } else if (spaceBelow >= needed) {
    placement = 'bottom';
  } else if (spaceAbove >= needed) {
    placement = 'top';
  } else {
    placement = spaceBelow >= spaceAbove ? 'bottom' : 'top';
  }

  let top =
    placement === 'bottom'
      ? sBottom + gap
      : sTop - gap - h;

  top = Math.max(margin, Math.min(params.viewportHeight - margin - h, top));

  const idealLeft = sCenterX - w / 2;
  const left = Math.max(margin, Math.min(params.viewportWidth - margin - w, idealLeft));

  return {
    top: Math.round(top),
    left: Math.round(left),
    placement,
  };
}
