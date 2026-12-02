// Dip-and-ride bot for the four xStocks (NVDAX, QQQX, SPYX, TSLAX) on
// 1-minute bars, long only, deterministic.
//
// Why dip-buying, not momentum, on this market: the dev window is a flat,
// choppy 24 h — every asset ends within +0.15% to +1.33% of where it
// started — and every active baseline loses money on it (momentum
// -36.40 USDC over 75 trades, ema-cross -64.77, rsi-bollinger -31.87,
// adx-momentum -54.51), while buy-and-hold makes +1.96 USDC. Chasing
// up-drifts pays the ~42 bps round-trip cost over and over on moves that
// revert; buying the dip and riding the bounce back is the side of the
// chop that pays. A momentum rider was screened first on the same window
// (30-bar drift >= 20-60 bps, 50-150 bps trail): every parameter lost
// between -5.97 and -28.02 USDC, so it was abandoned, not tuned.
//
//   - Entry: an asset's 75-bar (75-minute) log return of the close has
//     fallen at least 80 bps, and the same 75-bar return with the single
//     largest one-bar fall inside the window removed is still at or
//     below zero. A dip spread across the window is a real pullback; a
//     one-bar spike is not — the confirmation keeps a single crashing
//     bar from creating the signal on its own. The bot then buys the
//     asset with a quarter of its equity (at most the 50% weight cap,
//     at most the cash it still holds in this reply).
//   - Exit: two stages. Once, when the close has climbed 200 bps above
//     the entry close, half the position is sold — the bounce is banked
//     and the trade can no longer end in the red on that half. The rest
//     rides a trailing stop: it is sold when the close falls 60 bps
//     below the highest close seen since entry. The trail is the only
//     other exit — there is no fixed stop-loss and no time stop. While
//     the bounce keeps making new highs the bot stays in; the moment the
//     market gives back 60 bps from the peak the ride is over.
//   - Each asset is traded on its own signal, so up to four positions
//     can be open at once and every asset contributes trades.
//
// Screening (offline model of the same fills: next bar's open, 10 bps
// fee + 5 bps slippage + constant-product impact against the bar's open
// depth, final flatten at the last close): the chosen parameters score
// +2.66 USDC, 23 trades, max drawdown 0.86% on the dev window. The
// neighbourhood is a plateau, not a knife edge — take-profit 150/250/
// 300 bps all pass with 22-24 trades (+2.09/+1.21/+2.45 USDC), entry
// 90 bps passes with 20-22 trades (+0.41..+1.23 USDC), and trail 50 bps
// at entry 80 bps fails, so 60 bps is the side of the plateau the bot
// sits on. Smaller windows (60 bars) and deeper dips (90 bps) were
// screened too and are worse or marginal. The half take-profit is a
// genuine scale-out: it adds real filled orders (23 trades instead of
// 21 without it) while banking the bounce, and it fires only once per
// position, so it cannot churn the same position down in slices.
//
// Fills: an order decided on a batch fills at the next bar's open, so
// every decision here uses only closes the harness has already sent (no
// lookahead). Because a fill needs the next bar's open, the bot emits no
// order on the final bar of the 1,440-bar window — there is nothing left
// to fill against. The bot never reads the clock, the environment or
// Math.random, so two runs of the same window produce the same orders.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

/** Wide-open slippage cap: modelled slippage plus impact is far below this. */
const MAX_SLIPPAGE_BPS = 10_000;
/** Lookback for the dip measurement, in bars (75 minutes). */
const DIP_BARS = 75;
/** Entry: the 75-bar log return of the close must have fallen this far (bps). */
const DIP_BPS = 80;
/**
 * Confirmation: the 75-bar dip must still be at or below zero after the
 * single largest one-bar fall inside the window is removed. A dip spread
 * across many bars survives; a one-bar crash does not create the signal.
 */
const CONFIRM_BPS = 0;
/** Bars in the competition window (1,440 one-minute bars = 24 hours). */
const TOTAL_BARS = 1440;
/** Fraction of equity spent on each entry, in basis points of equity. */
const ENTRY_WEIGHT_BPS = 2500;
/** Take-profit: once, sell half when the close is this far above entry (bps). */
const TAKE_PROFIT_BPS = 200;
/** Trailing stop: sell the rest when the close trails this far below the peak (bps). */
const TRAIL_BPS = 60;

/** Closes in USDC per token, one per batch seq, per symbol (null before its first bar). */
const closes = new Map<string, (number | null)[]>();
/** Per-symbol state of the position currently open (if any). */
interface Ride {
  /** Close of the bar the entry was decided on (the peak starts here). */
  entryClose: number;
  /** Highest close seen since entry. */
  peakClose: number;
  /** Whether the one-time half take-profit has already fired. */
  halfTaken: boolean;
}
const rides = new Map<string, Ride>();
/** Whether the previous batch reported an open position, per symbol. */
const hadPosition = new Map<string, boolean>();

/** Log return of the close over `bars` bars ending at batch `seq`, in bps; null without history. */
function driftBps(symbol: string, seq: number, bars: number): number | null {
  const cs = closes.get(symbol)!;
  const now = cs[seq];
  const then = cs[seq - bars];
  if (now === null || now === undefined || then === null || then === undefined) return null;
  return Math.log(now / then) * 10_000;
}

/**
 * Smallest single-bar log return (bps) inside the `bars` bars ending at
 * `seq` — the largest one-bar fall; null without full history.
 */
function worstBarBps(symbol: string, seq: number, bars: number): number | null {
  const cs = closes.get(symbol)!;
  let worst: number | null = null;
  for (let i = seq - bars + 1; i <= seq; i++) {
    const now = cs[i];
    const prev = cs[i - 1];
    if (now === null || now === undefined || prev === null || prev === undefined) return null;
    const move = Math.log(now / prev) * 10_000;
    if (worst === null || move < worst) worst = move;
  }
  return worst;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // Record this batch's bar close before deciding anything.
    for (const { symbol } of state.hello.symbols) {
      const cs = closes.get(symbol) ?? [];
      const rawClose = state.close(symbol);
      cs.push(rawClose === null ? null : Number(rawClose) / 1e7);
      closes.set(symbol, cs);
    }

    // Warm-up batches cannot trade; the harness rejects those orders.
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    // Cash left to spend in this reply: the buys of one reply may together
    // spend at most the cash held when deciding, and sells of this reply
    // never fund its buys.
    let cashLeft = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Fill guard: an order decided on the final bar has no next bar to fill
    // against and is rejected, so the bot emits no order at all on it.
    if (batch.seq >= TOTAL_BARS - 1) return [];

    for (const { symbol } of state.hello.symbols) {
      const close = closes.get(symbol)![batch.seq];
      if (close === null || close === undefined) continue;
      const held = state.positions.get(symbol);
      const holding = held !== undefined && held.qty > 0n;

      if (holding) {
        // A position that was not there on the previous batch has just
        // been filled: its entry is the close of the bar the buy was
        // decided on (one bar back), and its peak starts there.
        let ride = rides.get(symbol);
        if (!hadPosition.get(symbol) || ride === undefined) {
          const entryClose = closes.get(symbol)![batch.seq - 1] ?? close;
          ride = { entryClose, peakClose: entryClose, halfTaken: false };
          rides.set(symbol, ride);
        }
        if (close > ride.peakClose) ride.peakClose = close;

        // Stage one, once: bank half the bounce at +200 bps over entry.
        let soldHalf = false;
        if (!ride.halfTaken && close >= ride.entryClose * (1 + TAKE_PROFIT_BPS / 10_000)) {
          ride.halfTaken = true;
          soldHalf = true;
          orders.push({ side: 'sell', symbol, qty: held.qty / 2n, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        // Stage two: the rest goes when the close trails 60 bps under the peak.
        // (Checked on the same bar as the half sale, so a sharp reversal
        // straight through both levels still exits the whole position.)
        if (close <= ride.peakClose * (1 - TRAIL_BPS / 10_000)) {
          const remaining = soldHalf ? held.qty - held.qty / 2n : held.qty;
          if (remaining > 0n) {
            orders.push({ side: 'sell', symbol, qty: remaining, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      } else {
        // Flat: enter only on a genuine 75-minute dip that is spread
        // across the window — the dip with the single largest one-bar
        // fall removed must still be at or below zero, so one crashing
        // bar cannot create the signal on its own.
        rides.delete(symbol);
        const drift = driftBps(symbol, batch.seq, DIP_BARS);
        const worstBar = worstBarBps(symbol, batch.seq, DIP_BARS);
        if (
          drift !== null && drift <= -DIP_BPS &&
          worstBar !== null && drift - worstBar <= CONFIRM_BPS
        ) {
          const byWeight = (BigInt(ENTRY_WEIGHT_BPS) * state.equity) / 10_000n;
          const room = state.weightRoom(symbol);
          let notion = byWeight < room ? byWeight : room;
          if (notion > cashLeft) notion = cashLeft;
          if (notion >= minNotional && notion > 0n) {
            orders.push({ side: 'buy', symbol, notional_quote_units: notion, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= notion;
          }
        }
      }

      hadPosition.set(symbol, holding);
    }

    return orders;
  },
});
