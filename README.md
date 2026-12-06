[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/trtglhdry-commits/btc-ledger-20261206/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/trtglhdry-commits/btc-ledger-20261206/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger bot

A trading bot for the make.fun competition **BTC Ledger: Trade 14 Assets, Keep the
Most BTC** — it trades ETH, SOL and RAY against BTC on 15-minute candles, starting
with 1 BTC of paper money, and is scored on the BTC it finishes with times one minus
its worst drawdown. The bot gets fully invested on day one (ETH 50%, SOL 25%,
RAY 25%), protects each position with a 6% trailing stop, and only re-enters after a
fresh 48-close breakout high — three rules, no extra signals, all money math in exact
integers.

## Strategy summary

- **First entry:** buy a fixed share of total holdings on each asset's first line —
  ETH 50%, SOL 25%, RAY 25% — tracking its own BTC balance and pending-buy
  reservations so every buy it sends is affordable.
- **Trailing stop:** while holding, sell 100% the moment the latest close falls 6%
  below the highest close seen since the position opened (`close × 100 < peak × 94`).
- **Re-entry:** after an exit, buy 50% only when the latest close beats the maximum
  close of the previous 48 closes. Never buys while holding; never sells what it does
  not hold.
- **Fills and fees:** orders fill at the next candle's open with the 0.3% fee applied
  exactly as the rules state; fills are tracked per asset (a fill is confirmed when
  the next line arrives at `t + 900000`, a later line means rejection).
- **Determinism:** no randomness, clock, network or floats for money — BigInt
  throughout, so the two graded runs agree byte for byte. See
  [STRATEGY.md](STRATEGY.md) for the full write-up.

## How to grade locally

From the kit directory (the kit is what the server grades the dev phase with):

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-ledger-20261206 --driver process
```

Expected on the dev window (2026-12-01 → 2026-12-04): score 1.0626 × 10¹² pBTC,
final BTC 1.083, worst drawdown 1.92%, 3 filled trades, with the two executions
reproduced byte for byte.

## Files

- `main.ts` — the bot. Node 22 erasable TypeScript, no imports, stdlib only.
- `STRATEGY.md` — how the bot decides.
- `LICENSE` — MIT.
