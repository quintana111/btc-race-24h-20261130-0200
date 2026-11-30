// btc-race-24h-20261130-0200 — v2 (revised)
// Long-biased swing bot with a trend overlay, built from the dev window's own shape:
// the window is four 6h blocks (+5, -127, +243, -107 bps) with a steady +243 bp rally
// in block 2 and a +155 bp bounce inside block 3's drop. The plain swing (v1) churned
// on noise and lost $3.36, so v2 adds three rules around the same ref-price core:
//   - Rally hold: skip the 30% take-profit while the 60-min return is above +80 bps,
//     so the bot rides the block-2 rally instead of selling into it.
//   - Trend-filtered dip buys: never buy a dip while the 60-min return is below -60 bps
//     (no catching knives in the -127/-107 blocks); buy the dips that precede bounces.
//   - Breakout add: add $250 while the 60-min return is above +100 bps, up to ~$900
//     of position, to size into a real rally.
//   - Trailing stop: after riding a rally, sell 50% if the close falls 80 bps below the
//     peak since the last buy, to keep the rally's gains when it turns.
// Core (unchanged): buy $500 on the first tradeable bar; sell 30% at ref x 1.0040;
// buy $250 at ref x 0.9970; ref is the close at the last trade decision.
// No clock, no randomness, no network — pure bigint math on the closes seen so far.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 200;
const FIRST_BUY_USDC = 500_000_000n; // $500, in USDC raw units (1e6 per USDC)
const ADD_BUY_USDC = 250_000_000n; // $250
const SELL_FRAC_BPS = 3000n; // sell 30% of the position
const SELL_UP_BPS = 40n; // sell when close >= ref * 1.0040
const DIP_DOWN_BPS = 30n; // dip-buy when close <= ref * 0.9970
const MIN_NOTIONAL = 1_000_000n; // $1, in USDC raw units
const TREND_BARS = 60;
const RALLY_HOLD_BPS = 80n; // skip sells while the 60-min return is above this
const DIP_TREND_MIN_BPS = -60n; // skip dip buys while the 60-min return is below this
const BREAKOUT_MIN_BPS = 100n; // add $250 while the 60-min return is above this
const MAX_POSITION_USDC = 900_000_000n; // stop adding once the position is ~$900
const TRAIL_DROP_BPS = 80n; // trailing stop: 80 bps below the peak since the last buy
const TRAIL_SELL_FRAC_BPS = 5000n; // sell 50% on the trailing stop

let ref: bigint | null = null;
let decided = false;
let rodeRally = false;
let peak: bigint | null = null;
const closes: bigint[] = [];

// The 60-minute return in bps, or null until 60 closes of history exist.
function trend60(): bigint | null {
  if (closes.length <= TREND_BARS) return null;
  const old = closes[closes.length - 1 - TREND_BARS];
  const now = closes[closes.length - 1];
  return ((now - old) * 10000n) / old;
}

await runBars({
  onBatch(state) {
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    closes.push(close);
    const pos = state.positions.get(SYMBOL);
    const qty = pos?.qty ?? 0n;
    const trend = trend60();

    // First tradeable bar: buy $500 (or whatever cash is left, if less).
    if (!decided) {
      decided = true;
      ref = close;
      peak = close;
      const spend = state.cash < FIRST_BUY_USDC ? state.cash : FIRST_BUY_USDC;
      if (spend < MIN_NOTIONAL) return [];
      const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }
    if (ref === null) ref = close;
    if (peak === null) peak = close;
    if (close > peak) peak = close;

    // Trailing stop, only after we rode a rally (skipped sells to hold through it).
    if (rodeRally && qty > 0n && close * 10000n <= peak * (10000n - TRAIL_DROP_BPS)) {
      const sellQty = (qty * TRAIL_SELL_FRAC_BPS) / 10000n;
      if (sellQty > 0n && state.value(SYMBOL, sellQty, close) >= MIN_NOTIONAL) {
        rodeRally = false;
        ref = close;
        peak = close;
        const order: SellInput = { side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    // Take 30% off at +40 bps over the reference — unless a rally is running.
    const rallying = trend !== null && trend > RALLY_HOLD_BPS;
    if (qty > 0n && close * 10000n >= ref * (10000n + SELL_UP_BPS)) {
      if (rallying) {
        rodeRally = true;
      } else {
        const sellQty = (qty * SELL_FRAC_BPS) / 10000n;
        if (sellQty > 0n && state.value(SYMBOL, sellQty, close) >= MIN_NOTIONAL) {
          ref = close;
          peak = close;
          const order: SellInput = { side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [order];
        }
      }
    }

    // Breakout add: strong 60-min momentum and room to add.
    if (trend !== null && trend > BREAKOUT_MIN_BPS && state.cash >= ADD_BUY_USDC) {
      if (state.value(SYMBOL, qty, close) < MAX_POSITION_USDC) {
        ref = close;
        peak = close;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: ADD_BUY_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    // Dip buy: 30 bps under the reference, but not in a freefall.
    const freefall = trend !== null && trend < DIP_TREND_MIN_BPS;
    if (!freefall && close * 10000n <= ref * (10000n - DIP_DOWN_BPS)) {
      const spend = state.cash < ADD_BUY_USDC ? state.cash : ADD_BUY_USDC;
      if (spend >= MIN_NOTIONAL) {
        ref = close;
        peak = close;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    return [];
  },
});
