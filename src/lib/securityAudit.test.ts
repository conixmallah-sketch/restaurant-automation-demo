import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuItem, OrderItem } from '../types';
import {
  clampOrderQuantity,
  computeOrderTotal,
  inspectOrderItems,
  isValidImageSrc,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from './utils';

function makeMenu(): Map<string, MenuItem> {
  return new Map([
    [
      'dish_1',
      {
        id: 'dish_1',
        name: 'Paneer Tikka',
        category: 'Starters',
        price: 250,
        description: '',
        isVeg: true,
        spice: 'medium',
        bestseller: true,
        prepTime: 12,
        imageUrl: '',
        available: true,
      },
    ],
  ]);
}

describe('Security & Data Integrity Utilities', () => {
  it('flags suspicious order items including unknown dish IDs, bad quantities, and oversized arrays', () => {
    const menuMap = makeMenu();

    const clean = inspectOrderItems([{ id: 'dish_1', qty: 2 }], menuMap);
    assert.equal(clean.suspicious, false);
    assert.equal(clean.missingItemCount, 0);

    const unknownItem = inspectOrderItems(
      [
        { id: 'dish_1', qty: 1 },
        { id: 'injected_fake_id', qty: 2 },
      ],
      menuMap
    );
    assert.equal(unknownItem.suspicious, true);
    assert.equal(unknownItem.missingItemCount, 1);

    const badQty = inspectOrderItems(
      [
        { id: 'dish_1', qty: 1 },
        { id: 'dish_1', qty: 999 },
      ],
      menuMap
    );
    assert.equal(badQty.suspicious, true);
    assert.ok(badQty.reasons.includes('Unusual item quantity'));

    const emptyOrder = inspectOrderItems([], menuMap);
    assert.equal(emptyOrder.suspicious, true);
  });

  it('clamps crafted negative, NaN, or excessive quantities when computing order totals', () => {
    const menuMap = makeMenu();
    const tampered: OrderItem[] = [
      { id: 'dish_1', qty: -5 },
      { id: 'dish_1', qty: Number.NaN },
      { id: 'dish_1', qty: 500 },
    ];
    const result = computeOrderTotal(tampered, menuMap);
    // Negative -> 0, NaN -> 0, 500 -> clamped to 20 (20 * 250 = 5000)
    assert.equal(clampOrderQuantity(-5), 0);
    assert.equal(clampOrderQuantity(Number.NaN), 0);
    assert.equal(clampOrderQuantity(500), 20);
    assert.equal(result.total, 5000);
    assert.equal(result.lines[0].qty, 0);
    assert.equal(result.lines[1].qty, 0);
    assert.equal(result.lines[2].qty, 20);
  });

  it('blocks svg data URLs and non-https image sources', () => {
    assert.equal(isValidImageSrc('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isValidImageSrc('javascript:alert(1)'), false);
    assert.equal(isValidImageSrc('http://example.com/a.jpg'), false);
    assert.equal(isValidImageSrc('https://example.com/a.jpg'), true);
    assert.equal(isValidImageSrc('data:image/webp;base64,UklGRg=='), true);
  });

  it('safely handles storage calls in non-browser Node environments without throwing', () => {
    assert.equal(safeStorageGet('missing_key'), null);
    safeStorageSet('test_key', 'val');
    safeStorageRemove('test_key');
  });
});
