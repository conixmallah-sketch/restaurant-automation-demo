import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTableQrUrl,
  clampNumberOfTables,
  extractTableCodeParam,
  generateRandomTableCode,
  isValidTableCode,
  isValidTableNumberStr,
  MAX_TABLES,
} from './qrParams';

describe('Random Table Code Helpers & QR URL Parsing', () => {
  it('enforces maximum of 50 tables', () => {
    assert.equal(MAX_TABLES, 50);
    assert.equal(clampNumberOfTables(12), 12);
    assert.equal(clampNumberOfTables(50), 50);
    assert.equal(clampNumberOfTables(120), 50);
    assert.equal(clampNumberOfTables(0), 12);
    assert.equal(clampNumberOfTables(-5), 12);

    assert.equal(isValidTableNumberStr('1'), true);
    assert.equal(isValidTableNumberStr('50'), true);
    assert.equal(isValidTableNumberStr('0'), false);
    assert.equal(isValidTableNumberStr('51'), false);
  });

  it('generates unique 7-character lowercase alphanumeric codes and avoids collisions', () => {
    const used = new Set<string>();
    for (let i = 0; i < MAX_TABLES; i += 1) {
      const code = generateRandomTableCode(used);
      assert.equal(code.length, 7);
      assert.equal(isValidTableCode(code), true);
      assert.equal(used.has(code), false);
      used.add(code);
    }
    assert.equal(used.size, MAX_TABLES);
  });

  it('builds and parses /?table=<code> URLs while rejecting sequential numeric URLs', () => {
    const code = 'hdu1v33';
    const url = buildTableQrUrl('https://restaurant.example', code);
    assert.equal(url, 'https://restaurant.example/?table=hdu1v33');

    const parsed = extractTableCodeParam('?table=hdu1v33');
    assert.equal(parsed.rawTableParam, 'hdu1v33');
    assert.equal(parsed.validTableCode, 'hdu1v33');

    // Uppercase input normalizes cleanly to lowercase 7-char code
    const upperParsed = extractTableCodeParam('?table=HDU1V33');
    assert.equal(upperParsed.validTableCode, 'hdu1v33');

    // Sequential numeric URL /?table=1 must be rejected
    const sequential = extractTableCodeParam('?table=1');
    assert.equal(sequential.rawTableParam, '1');
    assert.equal(sequential.validTableCode, '');

    // Malformed / short / traversal codes must be rejected
    assert.equal(extractTableCodeParam('?table=../8').validTableCode, '');
    assert.equal(extractTableCodeParam('?table=abc12').validTableCode, '');
    assert.equal(extractTableCodeParam('?table=abcd1234').validTableCode, '');
  });
});
