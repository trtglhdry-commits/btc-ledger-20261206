// BTC Ledger bot — diversified early entry, 6% trailing stop, 48-close breakout re-entry.
//
// Strategy (see STRATEGY.md for the full write-up):
//   1. On each asset's first line, buy a fixed share of total holdings: ETH 50%, SOL 25%, RAY 25%.
//   2. While holding, sell 100% the moment the latest close falls 6% below the highest close
//      seen since the position opened (a trailing stop, exact integer math).
//   3. After an exit, re-enter with 50% only when the latest close beats the highest close
//      of the previous 48 closes.
//   4. Nothing else trades.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way, nothing else:
//   - In:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit; volume is "0".
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N} (N: 20..100).
//     Exactly one answer per input line, before the next line is sent. Read until EOF, then exit.
//
// Market mechanics the bot tracks, exactly as the rules state them:
//   - An order decided on a line fills at the open of that asset's next candle. The bot learns
//     of the fill when the asset's next line arrives with t == pending.t + 900000; a later line
//     means the order was rejected (no candle at the next step). An order on the last step
//     never fills.
//   - Buy N spends floor(E x N / 100) pBTC, where E is total holdings (BTC balance + every
//     position at its latest close). The buy is rejected when the spend exceeds the BTC
//     balance less the spends of other buys still waiting to fill, so the bot tracks its own
//     balance and the reserved spends of pending buys and only sends affordable buys.
//   - A buy fills at the next open: qty = floor(floor(spend x 9970 / 10000) x 10^12 / open),
//     and the balance falls by the spend at the fill, not before.
//   - Sell N sells floor(floor(E x N / 100) x 10^12 / latest close) units, or the whole
//     position when that is as much or more; proceeds are floor(value(qty, open) x 9970 / 10000).
//   - Every trade pays a 0.3% fee, applied at the fill as above.
//
// Determinism: no randomness, no clock, no network, no floats for money — every amount is a
// BigInt. A malformed or empty line is answered hold. Nothing is ever written to stderr.

const STEP_MS = 15 * 60_000; // 900000 ms between one step's close and the next.
const PENCE = 1_000_000_000_000n; // 10^12: pBTC per BTC, and 10^-12 units per whole unit.
const START_BALANCE = 1_000_000_000_000n; // 1 BTC in pBTC.
const FEE_NUM = 9_970n; // Keep 99.7% after the 0.3% fee.
const FEE_DEN = 10_000n;
const REENTRY_PCT = 50;
const REENTRY_LOOKBACK = 48;
const INITIAL_PCT: { [asset: string]: number } = { ETH: 50, SOL: 25, RAY: 25 };
const TRAILING_NUM = 94n; // Sell when close x 100 < peak x 94 (a 6% fall from the peak).
const TRAILING_DEN = 100n;
const HOLD = '{"action":"hold"}';

type Side = 'buy' | 'sell';

/** An order decided on a line but not yet filled (at most one per asset at a time). */
interface PendingOrder {
  side: Side;
  t: number; // t of the line the order was decided on.
  spend: bigint; // Buy: pBTC the fill will take from the balance.
  units: bigint; // Sell: units the fill will take from the position.
}

/** One asset's view of the market and of the bot's own position in it. */
interface AssetState {
  closes: bigint[]; // Closes of past lines, oldest first (the current line is appended after deciding).
  latestClose: bigint;
  qty: bigint; // Units held, counted in 10^-12 units.
  held: boolean;
  entered: boolean; // An initial buy has filled for this asset.
  exited: boolean; // A sell has filled and no buy has filled since.
  peak: bigint; // Highest close seen while holding; set to the close on the buy-fill line.
  pending: PendingOrder | null;
}

function freshState(): AssetState {
  return {
    closes: [],
    latestClose: 0n,
    qty: 0n,
    held: false,
    entered: false,
    exited: false,
    peak: 0n,
    pending: null,
  };
}

let balance: bigint = START_BALANCE;
let reserved: bigint = 0n; // Spends of buy orders decided but not yet filled.
const assets = new Map<string, AssetState>();

function stateFor(asset: string): AssetState {
  let v = assets.get(asset);
  if (v === undefined) assets.set(asset, (v = freshState()));
  return v;
}

/** floor(qty x price / 10^12): the pBTC value of qty units at price pBTC per whole unit. */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / PENCE;
}

/** Total holdings E: BTC balance + every position at its latest close. */
function totalHoldings(): bigint {
  let e = balance;
  for (const v of assets.values()) {
    if (v.qty > 0n) e += valueOf(v.qty, v.latestClose);
  }
  return e;
}

/** Highest of the last n closes recorded before the current line (0n when there are none). */
function maxPrevClose(v: AssetState, n: number): bigint {
  let m = 0n;
  const start = Math.max(0, v.closes.length - n);
  for (let i = start; i < v.closes.length; i++) {
    if (v.closes[i] > m) m = v.closes[i];
  }
  return m;
}

/**
 * Settle the order decided on this asset's previous line. A fill happens when this line
 * closes exactly one step after the order's line, at this line's open; a later line means
 * the asset had no candle at the next step and the order was rejected. A buy whose quantity
 * floors to 0 is rejected at the fill and takes no BTC.
 */
function settle(v: AssetState, t: number, open: bigint, close: bigint): void {
  const p = v.pending;
  if (p === null) return;
  v.pending = null;
  if (t === p.t + STEP_MS) {
    if (p.side === 'buy') {
      reserved -= p.spend;
      const afterFee = (p.spend * FEE_NUM) / FEE_DEN;
      const qty = (afterFee * PENCE) / open;
      if (qty > 0n) {
        balance -= p.spend;
        v.qty += qty;
        v.held = true;
        v.entered = true;
        v.exited = false;
        v.peak = close;
      }
    } else {
      balance += (valueOf(p.units, open) * FEE_NUM) / FEE_DEN;
      v.qty -= p.units;
      if (v.qty <= 0n) {
        v.qty = 0n;
        v.held = false;
      }
      v.exited = true;
    }
  } else if (t > p.t + STEP_MS) {
    // Rejected: no candle at the next step. A rejected buy frees its reservation; a
    // rejected sell leaves the position untouched.
    if (p.side === 'buy') reserved -= p.spend;
  }
}

/**
 * The decision for one candle line. A line that cannot be read (not JSON, or a price that
 * is not a decimal integer of at most 20 digits) is answered hold, so the bot stays in
 * lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !/^[A-Z0-9]{1,20}$/.test(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tNum = t as number;
  const openB = BigInt(open);
  const closeB = BigInt(close);
  const v = stateFor(asset);

  // 1. Settle the previous line's order, then take this line's close as the latest.
  settle(v, tNum, openB, closeB);
  v.latestClose = closeB;
  if (v.held && closeB > v.peak) v.peak = closeB;

  let answer = HOLD;

  // 2. First entry: a fixed share of total holdings, retried on later lines until a buy fills.
  const firstPct = INITIAL_PCT[asset];
  if (!v.entered && !v.held && v.pending === null && firstPct !== undefined) {
    const spend = (totalHoldings() * BigInt(firstPct)) / 100n;
    if (spend > 0n && spend <= balance - reserved) {
      reserved += spend;
      v.pending = { side: 'buy', t: tNum, spend, units: 0n };
      answer = `{"action":"buy","pct":${firstPct}}`;
    }
  } else if (v.held && v.pending === null) {
    // 3. Trailing stop: sell everything once the close falls 6% below the peak.
    if (closeB * TRAILING_DEN < v.peak * TRAILING_NUM) {
      const e = totalHoldings();
      let units = (e * PENCE) / closeB; // Sell 100%: floor(E x 10^12 / latest close).
      if (units > v.qty) units = v.qty;
      if (units > 0n) {
        v.pending = { side: 'sell', t: tNum, spend: 0n, units };
        answer = '{"action":"sell","pct":100}';
      }
    }
  } else if (v.exited && !v.held && v.pending === null) {
    // 4. Re-entry: only on a fresh 48-close high, with half of total holdings.
    const prevMax = maxPrevClose(v, REENTRY_LOOKBACK);
    if (v.closes.length > 0 && closeB > prevMax) {
      const spend = (totalHoldings() * BigInt(REENTRY_PCT)) / 100n;
      if (spend > 0n && spend <= balance - reserved) {
        reserved += spend;
        v.pending = { side: 'buy', t: tNum, spend, units: 0n };
        answer = `{"action":"buy","pct":${REENTRY_PCT}}`;
      }
    }
  }

  // The current close counts as a past close only from the next line on.
  v.closes.push(closeB);
  return answer;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its
 * line (the replay never sends one), an empty line is a line, and a last line with no
 * newline is yielded too. Each line is answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // A decision that throws still gets an answer: hold, never silence.
  let out: string;
  try {
    out = decide(line);
  } catch {
    out = HOLD;
  }
  // Wait for the pipe to take the answer before reading on: one line out per line in.
  if (!process.stdout.write(`${out}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
