// SandwichScope server: static UI + JSON API.
// Data source: CoinGecko API (Analyst) when COINGECKO_API_KEY is set,
// otherwise the keyless GeckoTerminal API (same onchain dataset) so judges
// can run it with zero setup. The key never reaches the browser.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.js';

loadEnv(join(dirname(fileURLToPath(import.meta.url)), '.env'));
import { normalizeTrade, detectSandwiches, summarizePool, toxicityGrade, preTradeEstimate } from './lib/detect.js';

const PORT = process.env.PORT || 3000;
const KEY = process.env.COINGECKO_API_KEY || '';
const CG_BASE = 'https://pro-api.coingecko.com/api/v3/onchain';
const GT_BASE = 'https://api.geckoterminal.com/api/v2';
export const SOURCE = KEY ? 'CoinGecko API (Analyst)' : 'GeckoTerminal keyless (CoinGecko onchain data)';

const cache = new Map(); // url -> {at, data}
async function fetchJson(path, ttlMs = 45_000) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const url = (KEY ? CG_BASE : GT_BASE) + path;
  const headers = { Accept: 'application/json' };
  if (KEY) headers['x-cg-pro-api-key'] = KEY;
  let res = await fetch(url, { headers });
  if (res.status === 429) {           // keyless tier rate limit: one backoff retry
    await new Promise(r => setTimeout(r, 1500));
    res = await fetch(url, { headers });
  }
  if (!res.ok) throw new Error(`upstream ${res.status} for ${path}`);
  const data = await res.json();
  if (cache.size >= 200) cache.delete(cache.keys().next().value); // simple cap, evict oldest
  cache.set(path, { at: Date.now(), data });
  return data;
}

const poolAddr = id => id.replace(/^solana_/, '');

async function scanPool(pool) {
  const addr = poolAddr(pool.id);
  const raw = await fetchJson(`/networks/solana/pools/${addr}/trades`);
  const trades = (raw.data || []).map(normalizeTrade).filter(Boolean);
  const events = detectSandwiches(trades);
  const summary = summarizePool(trades, events);
  const a = pool.attributes || {};
  return {
    address: addr,
    name: a.name || addr.slice(0, 8),
    origin: pool.origin || 'lookup',
    reserveUsd: Number(a.reserve_in_usd || 0),
    volume24hUsd: Number(a.volume_usd?.h24 || 0),
    summary, grade: toxicityGrade(summary),
    events: events.map(e => ({ ...e, poolName: a.name, poolAddress: addr })),
  };
}

let scanCache = null;
let scanPending = null;
async function scanTrending(limit = KEY ? 10 : 6) {
  if (scanCache && Date.now() - scanCache.at < 60_000) return scanCache.data;
  if (scanPending) return scanPending;   // dedupe concurrent scans
  scanPending = doScanTrending(limit).finally(() => { scanPending = null; });
  return scanPending;
}
async function doScanTrending(limit) {
  // Sandwich activity concentrates in hot, low-liquidity pools: scan both
  // trending pools and newly created pools, deduped by address.
  const [trend, fresh] = await Promise.all([
    fetchJson('/networks/solana/trending_pools?page=1&include=base_token,dex'),
    fetchJson('/networks/solana/new_pools?page=1&include=base_token,dex').catch(() => ({ data: [] })),
  ]);
  const half = Math.ceil(limit / 2);
  const seen = new Set();
  const pools = [];
  for (const [list, origin, take] of [[trend.data, 'trending', half], [fresh.data, 'new', limit - half]]) {
    let added = 0;
    for (const p of list || []) {
      if (added >= take) break;
      const addr = poolAddr(p.id);
      if (seen.has(addr)) continue;
      seen.add(addr); pools.push({ ...p, origin }); added++;
    }
  }
  const results = [];
  for (const p of pools) {           // sequential: respect rate limits
    await new Promise(r => setTimeout(r, 350));
    try { results.push(await scanPool(p)); }
    catch (err) { results.push({ address: poolAddr(p.id), name: p.attributes?.name, origin: p.origin, error: String(err.message || err) }); }
  }
  const confW = { high: 3, medium: 2, low: 1 };
  const events = results.flatMap(r => r.events || [])
    .sort((x, y) => confW[y.confidence] - confW[x.confidence] || y.profitUsd - x.profitUsd || y.startTs - x.startTs);
  const attackers = new Map();
  for (const e of events) {
    const cur = attackers.get(e.attacker) || { wallet: e.attacker, events: 0, profitUsd: 0, victimVolUsd: 0 };
    cur.events++; cur.profitUsd += Math.max(0, e.profitUsd); cur.victimVolUsd += e.victimVolUsd;
    attackers.set(e.attacker, cur);
  }
  const out = {
    source: SOURCE, scannedAt: new Date().toISOString(),
    pools: results.map(({ events: _e, ...rest }) => rest),
    events,
    attackers: [...attackers.values()].sort((a, b) => b.events - a.events || b.profitUsd - a.profitUsd),
    totals: {
      poolsScanned: results.length,
      tradesScanned: results.reduce((s, r) => s + (r.summary?.tradeCount || 0), 0),
      events: events.length,
      extractedUsd: events.reduce((s, e) => s + Math.max(0, e.profitUsd), 0),
    },
  };
  scanCache = { at: Date.now(), data: out };
  return out;
}

async function scanAddress(addr) {
  // Try as pool first; if that fails, treat as token mint and scan its top pool.
  try {
    const d = await fetchJson(`/networks/solana/pools/${addr}?include=base_token,dex`);
    return await scanPool(d.data);
  } catch {
    const d = await fetchJson(`/networks/solana/tokens/${addr}/pools?page=1`);
    const top = (d.data || [])[0];
    if (!top) throw new Error('No pool found for that address');
    return await scanPool(top);
  }
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/scan') return json(res, 200, await scanTrending());
    if (url.pathname.startsWith('/api/pool/')) {
      const addr = decodeURIComponent(url.pathname.slice(10)).trim();
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) return json(res, 400, { error: 'Invalid Solana address' });
      return json(res, 200, { source: SOURCE, ...(await scanAddress(addr)) });
    }
    if (url.pathname === '/api/estimate') {
      const reserveUsd = Number(url.searchParams.get('reserve') || 0);
      const tradeUsd = Number(url.searchParams.get('trade') || 0);
      const extractedBps = Number(url.searchParams.get('bps') || 0);
      if (!(reserveUsd > 0 && tradeUsd > 0)) return json(res, 400, { error: 'reserve and trade must be positive' });
      return json(res, 200, preTradeEstimate({ reserveUsd, tradeUsd, extractedBps }));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..')) return json(res, 400, { error: 'bad path' });
    const body = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'public', file));
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    json(res, 502, { error: String(err.message || err) });
  }
}
export default handler;   // Vercel serverless entry (api/index.js)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  http.createServer(handler).listen(PORT, () =>
    console.log(`SandwichScope on http://localhost:${PORT} | data: ${SOURCE}`));
}

