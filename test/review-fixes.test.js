import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTrade, detectSandwiches, summarizePool } from '../lib/detect.js';
import { parseEnv } from '../lib/env.js';
import { esc } from '../public/escape.js';

const raw = (over = {}) => ({ attributes: {
  kind: 'buy', block_timestamp: '2026-12-12T10:00:00Z', block_number: 1,
  tx_hash: 'tx1', tx_from_address: 'wallet1',
  from_token_amount: '1', to_token_amount: '1000',
  price_from_in_usd: '58', price_to_in_usd: '0.058', volume_in_usd: '58',
  is_anomalous: false, ...over,
}});

test('normalizeTrade rejects dirty records instead of producing NaN', () => {
  assert.ok(normalizeTrade(raw()));
  assert.equal(normalizeTrade(raw({ volume_in_usd: null })), null);
  assert.equal(normalizeTrade(raw({ to_token_amount: 'abc' })), null);
  assert.equal(normalizeTrade(raw({ block_timestamp: 'not-a-date' })), null);
  assert.equal(normalizeTrade(raw({ kind: 'transfer' })), null);
  assert.equal(normalizeTrade(null), null);
  const trades = [normalizeTrade(raw()), normalizeTrade(raw({ volume_in_usd: undefined }))].filter(Boolean);
  const s = summarizePool(trades, detectSandwiches(trades));
  assert.ok(Number.isFinite(s.extractedUsd));
});

test('parseEnv handles quotes, comments and export prefix', () => {
  const env = parseEnv('# comment\nCOINGECKO_API_KEY=abc123\nexport PORT=3000\nQUOTED="a b" # x\nEMPTY=\nBAD LINE\n');
  assert.equal(env.COINGECKO_API_KEY, 'abc123');
  assert.equal(env.PORT, '3000');
  assert.equal(env.QUOTED, 'a b');
  assert.equal(env.EMPTY, '');
});

test('esc neutralizes HTML in untrusted onchain names', () => {
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(esc('a"b\'c&d'), 'a&quot;b&#39;c&amp;d');
  assert.equal(esc(null), '');
});
