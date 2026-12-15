# SandwichScope

**A live toxic-flow monitor for Solana DEX pools.** SandwichScope scans recent
pool trades for suspected sandwich (MEV) patterns — *attacker buy → victim buy
→ attacker sell* — quantifies how much was extracted, ranks repeat extractors,
grades pool toxicity, and gives traders a pre-trade MEV risk estimate. Every
figure links back to a verifiable Solana transaction.

Built for **Long Tail: CoinGecko API Hackathon on Solana** — Trading &
Financial Markets track. Data by CoinGecko API.

## Why

Token screeners tell you if a token looks safe. Nobody shows you whether the
pool you're about to trade in is actively being farmed by sandwich bots, who
is doing it, or how much it costs victims. SandwichScope makes that extraction
visible with numbers a judge can verify on Solscan in one click.

Validated against live data on 2026-12-12: in the BEAT/SOL pool (reserve
≈ $78k, extreme trade velocity), one wallet (`3CEWKkfe…`) produced 16
suspected sandwich roundtrips in a single 300-trade window, extracting
≈ $18 in that window alone, while 9 of 10 trending pools scanned clean.
Extraction is concentrated, repeatable, and measurable — if you look.

## How CoinGecko API is used

CoinGecko onchain data is the product's core; without it there is nothing to
show. All calls are server-side (the key never reaches the browser):

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Live pool discovery for the toxic-flow feed |
| `GET /onchain/networks/solana/pools/{pool}/trades` | The raw evidence: tx hash, sender wallet, buy/sell, amounts, USD prices, slot, timestamp |
| `GET /onchain/networks/solana/pools/{pool}` | Pool reserve / volume for toxicity grading and pre-trade estimates |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Resolve a token mint to its top pool for user scans |

With `COINGECKO_API_KEY` set (Analyst plan), calls go to
`pro-api.coingecko.com/api/v3/onchain` with `x-cg-pro-api-key`. Without a key
the app falls back to the keyless GeckoTerminal API (same CoinGecko onchain
dataset) so judges can run it with zero setup. The UI labels the active source.

## How Solana is used

Everything analyzed is Solana mainnet activity: DEX pools (Raydium, Orca,
Meteora, PumpSwap…), wallets, slots and transactions. Each detected event
links to the frontrun, victim and backrun transactions on Solscan, and each
repeat extractor links to their account page. Read-only: no wallet connection,
no signing, no funds at risk.

## Methodology (and its limits)

An event is flagged when **all** of these hold in a pool's recent trades:

1. Wallet A buys the base token.
2. At least one other wallet buys after A.
3. Wallet A sells 85–115% of the base-token amount it bought, within
   **15 seconds** of its buy.
4. Each buy/sell pair is used at most once (no double-counting).

Confidence tiers: tighter timing, smaller slot gap, realized profit and a
near-1.0 roundtrip ratio raise confidence (high / medium / low).

Honest limits, shown in the UI too:

- This is a **heuristic pattern match, not proof of intent**. Fast
  scalping/arbitrage bots can produce similar shapes; events are labelled
  *suspected* and linked for verification.
- Attacker profit = backrun sell USD − frontrun buy USD from trade data;
  it excludes priority fees / Jito tips, so true net profit is lower.
- Victim overpay is an **estimate** against the last trade price before the
  frontrun, a proxy for the pre-attack price.
- Only the latest 300 trades per pool are scanned; quiet pools will
  (correctly) show zero events. Absence of evidence is reported as CLEAN for
  the scanned window only.
- Pre-trade impact uses constant-product math against half the pool reserve
  (quote side approximation); concentrated-liquidity pools differ.

## Run it

```bash
cp .env.example .env   # optional: add COINGECKO_API_KEY for Analyst limits
npm start              # http://localhost:3000
npm test               # detection-engine unit tests
```

Zero dependencies. Node ≥ 18.

## Screenshots

![Live toxic-flow feed](docs/screenshots/01-feed.png)
![Suspected sandwich events](docs/screenshots/02-events.png)
![Pool toxicity and repeat extractors](docs/screenshots/03-toxicity.png)
![Pre-trade MEV risk estimator](docs/screenshots/04-estimator.png)

## Built during the hackathon

New project, built from 2026-12-12 for Long Tail. No pre-existing codebase.

## Collaboration & PR Workflow

- **No direct push to `main`**: `main` is protected by repository ruleset (`protect-main`).
- **Branch + PR required**: `sudohusky` must create a feature branch for every change and open a Pull Request targeting `main`.
- **Review & Merge**: `sudohusky` cannot self-approve or merge PRs. All PRs require review and approval from `salonbas` before merging.
- **Concise PRs & Reviews**: Keep PR descriptions and review comments abstract and concise (summary of changes, key risks, verification) to minimize token usage.
