import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSandwiches, summarizePool, preTradeEstimate } from '../lib/detect.js';

const T = (ts, slot, wallet, kind, baseAmt, price) => ({
  ts, slot, wallet, kind, baseAmt, price, volUsd: baseAmt * price, tx: `${wallet}-${ts}-${kind}`,
});

test('detects a classic sandwich', () => {
  const trades = [
    T(100, 10, 'attacker', 'buy', 1000, 1.00),
    T(101, 14, 'victim', 'buy', 500, 1.05),
    T(102, 18, 'attacker', 'sell', 1000, 1.06),
  ];
  const ev = detectSandwiches(trades);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].attacker, 'attacker');
  assert.ok(ev[0].profitUsd > 0);
  assert.equal(ev[0].victimCount, 1);
  assert.equal(ev[0].confidence, 'high');
});

test('ignores roundtrip with no victim between', () => {
  const trades = [T(100, 10, 'a', 'buy', 1000, 1), T(102, 18, 'a', 'sell', 1000, 1.1)];
  assert.equal(detectSandwiches(trades).length, 0);
});

test('ignores slow roundtrip outside window', () => {
  const trades = [
    T(100, 10, 'a', 'buy', 1000, 1),
    T(110, 50, 'v', 'buy', 500, 1.05),
    T(140, 170, 'a', 'sell', 1000, 1.1),
  ];
  assert.equal(detectSandwiches(trades).length, 0);
});

test('does not reuse the same sell for multiple buys', () => {
  const trades = [
    T(100, 10, 'a', 'buy', 1000, 1),
    T(101, 14, 'a', 'buy', 1000, 1.01),
    T(102, 18, 'v', 'buy', 500, 1.05),
    T(103, 22, 'a', 'sell', 1000, 1.06),
  ];
  assert.equal(detectSandwiches(trades).length, 1);
});

test('summary + pre-trade math sanity', () => {
  const trades = [T(100, 10, 'a', 'buy', 1000, 1), T(101, 14, 'v', 'buy', 500, 1.05), T(102, 18, 'a', 'sell', 1000, 1.06)];
  const s = summarizePool(trades, detectSandwiches(trades));
  assert.equal(s.eventCount, 1);
  assert.ok(s.extractedBps > 0);
  const est = preTradeEstimate({ reserveUsd: 100000, tradeUsd: 1000 });
  assert.ok(est.impactBps > 150 && est.impactBps < 250);
  assert.equal(est.verdict, 'MEDIUM');
});
