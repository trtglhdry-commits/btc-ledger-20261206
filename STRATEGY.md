# STRATEGY.md — BTC Ledger bot

## Idea in one line

Get fully invested on day one across all three assets, let winners run behind a 6%
trailing stop, and only climb back in after a genuine breakout — because the score is
final BTC times (1 − worst drawdown), so protecting the upside matters as much as
growing it.

## How the bot decides

The bot reads one 15-minute candle line per asset (ETH, SOL, RAY, in that order) and
answers each line with exactly one decision. It keeps its own books — BTC balance,
positions, pending orders — in exact integers (BigInt, pBTC), mirroring the replay's
market rules, so it never sends an order the replay would reject for insufficient
funds.

### 1. First entry — diversified, on the first line

On each asset's first line the bot buys a fixed share of total holdings E (BTC balance
+ every position at its latest close):

- ETH 50%, SOL 25%, RAY 25% — 100% invested from the start.

The three buys are decided one line after another, so the bot reserves each buy's
spend as it goes and only sends a buy when `spend ≤ balance − reserved spends of
pending buys`. If a first buy is ever rejected (an asset with no candle at the next
step), it is retried on later lines until one fills. The split is deliberate: ETH is
the least volatile leg and gets half, while SOL and RAY — the higher-beta legs — get a
quarter each, so a single asset's crash cannot take the whole book.

### 2. Trailing stop — sell 100% on a 6% fall from the peak

While holding an asset the bot tracks `peak`, the highest close seen since the
position opened (set to the close on the buy-fill line, then `peak = max(peak, close)`
on every later close). On any line where

```
close × 100 < peak × 94
```

it sells 100% — the whole position, however small it has become. The comparison is
exact integer math, so there is no float drift and no threshold ambiguity. The stop
only ever moves up: a position that grinds higher keeps its gains, and a sharp
reversal exits before a drawdown can deepen. Nothing else sells.

### 3. Re-entry — only on a fresh 48-close high

After a sell fills, the bot stays out until the latest close exceeds the maximum close
of the previous 48 closes (12 hours), at which point it buys 50% of total holdings.
The breakout filter keeps it from buying back into the same downtrend that stopped it
out, and the half-size entry keeps half the book in BTC while the trend proves itself.
The bot never buys while it already holds an asset, and never sells what it does not
hold.

### 4. Nothing else trades

No EMA, no RSI, no extra signals. Three rules, four numbers (50/25/25, 6%, 48, 50%),
all chosen before seeing the dev window's outcome and validated once on it.

## Fill tracking

An order decided on a line fills at the open of that asset's next candle. The bot
learns of the fill when the asset's next line arrives with `t == pending.t + 900000`
and uses that line's open as the fill price; a later line means the order was
rejected (no candle at the next step). An order on the last step never fills.

- Buy fill: `qty = floor(floor(spend × 9970 / 10000) × 10^12 / open)`, balance falls
  by the spend at the fill, not before. A buy whose quantity floors to 0 is treated
  as rejected and takes no BTC.
- Sell fill: proceeds are `floor(value(qty, open) × 9970 / 10000)` and the balance
  rises by them. The units sold were fixed at decision time:
  `floor(floor(E × N / 100) × 10^12 / latest close)`, capped at the whole position.

Until a buy fills, its BTC still counts in total holdings, exactly as the rules say.

## Fees

Every trade pays the 0.3% fee, applied at the fill (`× 9970 / 10000`) on both buys
and sells, and the end-of-run closing sale is charged the same way by the replay.
The bot's bookkeeping applies the fee identically, so its internal balance always
matches the replay's.

## Determinism

No randomness, no clock, no network, no floats for money. The same candles always
produce the same decisions on every line, so the two graded runs agree byte for byte.
A malformed or empty line is answered `hold`. Nothing is written to stderr, nothing
is written after the last line, and the bot exits promptly at end of input.

## Local grade (dev window, 2026-12-01 → 2026-12-04)

```
node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process
```

Expected on the dev window: score 1.0626 × 10¹² pBTC (final BTC 1.083, worst
drawdown 1.92%, 3 filled trades — the three opening buys, held to the end of the
window). The two executions reproduce byte for byte.
