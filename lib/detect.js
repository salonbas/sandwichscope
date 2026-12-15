// SandwichScope detection engine.
// Pure functions, no I/O. Input: normalized trades (see normalizeTrade).
// A "suspected sandwich" = same wallet buys, one or more other wallets buy,
// then the first wallet sells a similar base-token amount within a tight
// time window. This is a heuristic pattern match, not proof of intent:
// fast scalping / arbitrage bots can produce similar shapes, so every event
// carries a confidence tier and the raw tx hashes for verification.

export function normalizeTrade(raw) {
  const a = raw?.attributes;
  if (!a || (a.kind !== 'buy' && a.kind !== 'sell')) return null;
  const kind = a.kind; // 'buy' | 'sell' relative to the pool's base token
  const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const baseAmt = num(kind === 'buy' ? a.to_token_amount : a.from_token_amount);
  const basePrice = num(kind === 'buy' ? a.price_to_in_usd : a.price_from_in_usd);
  const volUsd = num(a.volume_in_usd);
  const ts = Date.parse(a.block_timestamp) / 1000;
  // One dirty record must not poison a whole pool with NaN.
  if (![baseAmt, basePrice, volUsd, ts].every(Number.isFinite)) return null;
  if (!a.tx_hash || !a.tx_from_address) return null;
  return {
    ts,
    slot: a.block_number,
    tx: a.tx_hash,
    wallet: a.tx_from_address,
    kind,
    baseAmt,
    price: basePrice,
    volUsd,
    anomalous: Boolean(a.is_anomalous),
  };
}

const DEFAULTS = {
  maxDtSec: 15,        // frontrun -> backrun window
  minRatio: 0.85,      // sell base amount / buy base amount
  maxRatio: 1.15,
  minVictimUsd: 1,     // ignore dust victims
};

export function confidenceOf(e) {
  // Tight timing + small slot gap + realized profit = strongest signal.
  let score = 0;
  if (e.dtSec <= 3) score += 3; else if (e.dtSec <= 8) score += 2; else score += 1;
  if (e.slotDiff <= 12) score += 2; else if (e.slotDiff <= 40) score += 1;
  if (e.profitUsd > 0) score += 2;
  if (Math.abs(e.ratio - 1) <= 0.05) score += 1;
  if (score >= 7) return 'high';
  if (score >= 5) return 'medium';
  return 'low';
}

export function detectSandwiches(trades, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const sorted = trades.filter(t => t && Number.isFinite(t.volUsd)).sort((x, y) => x.ts - y.ts || x.slot - y.slot);
  const events = [];
  const usedBuy = new Set();
  const usedSell = new Set();

  for (let i = 0; i < sorted.length; i++) {
    const buy = sorted[i];
    if (buy.kind !== 'buy' || usedBuy.has(i)) continue;
    for (let j = i + 1; j < sorted.length; j++) {
      const sell = sorted[j];
      if (sell.ts - buy.ts > o.maxDtSec) break;
      if (usedSell.has(j) || sell.wallet !== buy.wallet || sell.kind !== 'sell') continue;
      const ratio = buy.baseAmt > 0 ? sell.baseAmt / buy.baseAmt : 0;
      if (ratio < o.minRatio || ratio > o.maxRatio) continue;
      const victims = sorted.slice(i + 1, j)
        .filter(t => t.kind === 'buy' && t.wallet !== buy.wallet && t.volUsd >= o.minVictimUsd);
      if (victims.length === 0) continue;

      const profitUsd = sell.volUsd - buy.volUsd;
      // Estimated victim overpay vs. the frontrun fill price (a proxy for the
      // pre-attack price). Labelled as an estimate everywhere it is shown.
      // Benchmark: last trade price before the frontrun (pre-attack proxy);
      // fall back to the frontrun fill price when the window starts at the buy.
      const benchmark = i > 0 ? sorted[i - 1].price : buy.price;
      const victimOverpayUsd = victims.reduce(
        (sum, v) => sum + v.baseAmt * Math.max(0, v.price - benchmark), 0);
      const e = {
        attacker: buy.wallet,
        buyTx: buy.tx, sellTx: sell.tx,
        startTs: buy.ts, dtSec: sell.ts - buy.ts, slotDiff: sell.slot - buy.slot,
        ratio, profitUsd, victimOverpayUsd,
        attackerBuyUsd: buy.volUsd, attackerSellUsd: sell.volUsd,
        victimCount: victims.length,
        victimVolUsd: victims.reduce((s, v) => s + v.volUsd, 0),
        victims: victims.map(v => ({ wallet: v.wallet, tx: v.tx, volUsd: v.volUsd, ts: v.ts })),
      };
      e.confidence = confidenceOf(e);
      events.push(e);
      usedBuy.add(i); usedSell.add(j);
      break; // one backrun per frontrun
    }
  }
  return events.sort((a, b) => b.startTs - a.startTs);
}

export function summarizePool(trades, events) {
  const buys = trades.filter(t => t.kind === 'buy').length;
  const volUsd = trades.reduce((s, t) => s + t.volUsd, 0);
  const extractedUsd = events.reduce((s, e) => s + Math.max(0, e.profitUsd), 0);
  const spanMin = trades.length
    ? (Math.max(...trades.map(t => t.ts)) - Math.min(...trades.map(t => t.ts))) / 60 : 0;
  return {
    tradeCount: trades.length, buyCount: buys, spanMin, volUsd,
    eventCount: events.length,
    profitableCount: events.filter(e => e.profitUsd > 0).length,
    highConfCount: events.filter(e => e.confidence === 'high').length,
    extractedUsd,
    // basis points of scanned volume extracted by suspected sandwiches
    extractedBps: volUsd > 0 ? (extractedUsd / volUsd) * 10000 : 0,
    eventsPer100Buys: buys > 0 ? (events.length / buys) * 100 : 0,
  };
}

export function toxicityGrade(summary) {
  // Transparent, deliberately simple grading on scanned-window stats.
  // Frequency (events per 100 buys) counts alongside extraction size:
  // a pool farmed on 13% of buys is toxic even when each bite is small.
  // Minimum event counts keep tiny samples (1 event in 5 buys = 20/100)
  // from grading TOXIC on rate alone. Frequency alone also cannot claim
  // "extraction" when no event was profitable (live 2026-12-14 evening:
  // a new pool with 11 suspected events, 0 profitable, $0 extracted);
  // that shape caps at RISKY via the frequency rule below.
  const bps = summary.extractedBps;
  const freq = summary.eventsPer100Buys ?? 0;
  const hasExtraction = (summary.profitableCount ?? 0) > 0 || (summary.extractedUsd ?? 0) > 0;
  if (summary.eventCount === 0) return { grade: 'CLEAN', label: 'No suspected sandwiches in scanned window' };
  // bps alone needs a minimum sample: live 2026-12-16 a 20-trade new pool
  // hit 560 bps from 2 low-confidence events on $902 scanned volume.
  if ((bps >= 50 && summary.eventCount >= 3) || summary.highConfCount >= 5 || (freq >= 10 && summary.eventCount >= 5 && hasExtraction)) return { grade: 'TOXIC', label: 'Frequent extraction detected' };
  if (bps >= 10 || summary.highConfCount >= 2 || (freq >= 3 && summary.eventCount >= 2)) return { grade: 'RISKY', label: 'Repeated suspected sandwiches' };
  return { grade: 'WATCH', label: 'Isolated suspected events' };
}

// Pre-trade estimate: constant-product price impact against the quote side
// of the pool (reserve_in_usd covers both sides, so quote reserve ~= half).
export function preTradeEstimate({ reserveUsd, tradeUsd, extractedBps = 0 }) {
  const quoteReserve = Math.max(reserveUsd / 2, 1);
  const impact = tradeUsd / (quoteReserve + tradeUsd); // fraction
  const impactBps = impact * 10000;
  // Sandwich attractiveness grows with impact: a bigger price move is worth
  // frontrunning. Suggested max slippage = impact + buffer, capped.
  const bufferBps = 30 + Math.min(extractedBps, 200);
  const suggestedMaxSlippageBps = Math.min(impactBps + bufferBps, 1500);
  const splitInto = impactBps > 300 ? Math.ceil(impactBps / 150) : 1;
  return { impactBps, suggestedMaxSlippageBps, splitInto,
           verdict: impactBps > 500 ? 'HIGH' : impactBps > 150 ? 'MEDIUM' : 'LOW' };
}
