import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSandwiches, summarizePool, preTradeEstimate, toxicityGrade } from '../lib/detect.js';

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

test('toxicity grade counts event frequency, not just extraction size', () => {
  const base = { extractedBps: 2, highConfCount: 1, profitableCount: 3, extractedUsd: 2.08 };
  // BEAT/SOL live shape 2026-12-14 morning: 17 events, 13.3/100 buys, small bites.
  assert.equal(toxicityGrade({ ...base, eventCount: 17, eventsPer100Buys: 13.3 }).grade, 'TOXIC');
  // DOOMSDAY/SOL live shape 2026-12-14 evening: 11 events, 37.9/100 buys,
  // but 0 profitable and $0 extracted — frequent pattern, not extraction.
  assert.equal(toxicityGrade({ extractedBps: 0, highConfCount: 0, profitableCount: 0, extractedUsd: 0, eventCount: 11, eventsPer100Buys: 37.9 }).grade, 'RISKY');
  assert.equal(toxicityGrade({ ...base, eventCount: 3, eventsPer100Buys: 4 }).grade, 'RISKY');
  // Tiny-sample guard: 1 event in 5 buys is 20/100 but not TOXIC.
  assert.equal(toxicityGrade({ ...base, eventCount: 1, eventsPer100Buys: 20 }).grade, 'WATCH');
  assert.equal(toxicityGrade({ ...base, eventCount: 0, eventsPer100Buys: 0 }).grade, 'CLEAN');
  // Extraction-size path needs a minimum sample (live 2026-12-16: 2 low-conf
  // events, 560 bps on $902 volume graded TOXIC 'Frequent extraction').
  assert.equal(toxicityGrade({ extractedBps: 560, highConfCount: 0, profitableCount: 2, extractedUsd: 50.5, eventCount: 2, eventsPer100Buys: 16.7 }).grade, 'RISKY');
  assert.equal(toxicityGrade({ extractedBps: 60, highConfCount: 0, profitableCount: 3, extractedUsd: 60, eventCount: 3, eventsPer100Buys: 1 }).grade, 'TOXIC');
});
