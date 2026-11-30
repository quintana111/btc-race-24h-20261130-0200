// btc-race-24h-20261130-0200 — v3 (revised)
// Cost-swing core + surge rider, built from systematic sweeps on THIS dev window.
// The window is four 6h blocks (+5, -127, +243, -107 bps). v1 (-$3.36) and v2
// (-$3.97) both failed the gate: their ref-ratchet sold 30% below average cost and
// their dip buys caught the block-1 knife, while the 60-min momentum they trusted
// lost money in simulation. The sweep that replaced them:
//   - Cost-swing (sell vs AVERAGE cost, not a ratcheting ref): buy $500 first bar;
//     sell ALL at +100 bps over avg cost; buy $250 at -80 bps under avg cost; stop
//     -250 bps under avg cost with a +40 bp bounce re-entry. Alone: +$11.28, 4 trades.
//     The band is a wide plateau (sell 80-120 / dip 60-100 all +$10.5 to +$11.9).
//   - Surge rider: a 3-min return above +40 bps means a real rally is running
//     (only 10 such bars in 1,440, clustered in 3 events). While one runs, suspend
//     the take-profit and ride: top the position up to $1,000 if cash allows, track
//     the peak, and sell ALL on a 100 bp trailing pullback. Alone the surge trade is
//     +$22.13; combined with the core it is +$20.29, 4 trades, max DD 1.38%.
//     Trail 90-120 bps is a smooth plateau (+$14.7 to +$20.8); surge >40 and >50
//     are identical, >30 is worse (false surges). No dip re-entry after an exit:
//     it re-bought into block 3's tail and cost -$5 on the dev window.
// Draft grade-local: +$20.2938, 4 trades, max DD 1.38%, 0 rejected, guardrails met.
// REVISION (this version): the average cost now comes from the harness itself —
// state.positions gives cost_quote_units, the true fill-based cost basis —
// instead of a hand-rolled notional-weighted mean of decision closes. The TP /
// dip / stop tests compare position value against that cost basis, which is
// scale-free (value/cost == close/avg-price) and stays correct if an order is
// rejected: a rejected buy leaves qty and cost untouched, so the bot simply
// retries the entry instead of carrying a phantom cost. The `traded` flag marks
// the first bar the bot actually holds a position, so a rejected first buy is
// retried rather than stranding the bot flat.
// No clock, no randomness, no network — pure bigint math on the closes seen so far.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 200;
const FIRST_BUY_USDC = 500_000_000n; // $500, in USDC raw units (1e6 per USDC)
const DIP_BUY_USDC = 250_000_000n; // $250
const FULL_POSITION_USDC = 1_000_000_000n; // $1,000
const MIN_NOTIONAL = 1_000_000n; // $1, in USDC raw units
const MIN_ADD_USDC = 250_000_000n; // only top up on a surge if at least $250 of room
const TP_UP_BPS = 100n; // sell all when the position is +100 bps over its cost basis
const DIP_DOWN_BPS = 80n; // dip-buy when the position is -80 bps under its cost basis
const STOP_DOWN_BPS = 250n; // stop out when the position is -250 bps under its cost basis
const STOP_BOUNCE_BPS = 40n; // re-enter $500 when close >= stop price * 1.0040
const SURGE_BARS = 3; // 3-minute return
const SURGE_MIN_BPS = 40n; // a rally is running when the 3-min return exceeds this
const TRAIL_DROP_BPS = 100n; // trailing exit: 100 bps below the peak since the surge

let peak: bigint | null = null; // peak close since the current surge began
let surgeMode = false;
let stopPrice: bigint | null = null;
let traded = false; // true once the bot has actually held a position
const closes: bigint[] = [];

// The 3-minute return in bps, or null until 3 closes of history exist.
function surgeReturn(): bigint | null {
  if (closes.length <= SURGE_BARS) return null;
  const old = closes[closes.length - 1 - SURGE_BARS];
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
    const costBasis = pos?.cost ?? 0n; // harness cost basis, USDC raw units
    const r3 = surgeReturn();

    // ---- flat: find an entry -------------------------------------------
    if (qty <= 0n) {
      // Flat means no surge is being ridden; drop any stale ride state so a
      // rejected surge entry cannot poison the next real position.
      surgeMode = false;
      peak = null;
      // Never yet held a position: buy $500 on the first tradeable bar. If
      // that order is rejected, `traded` stays false and we retry next bar.
      if (!traded) {
        const spend = state.cash < FIRST_BUY_USDC ? state.cash : FIRST_BUY_USDC;
        if (spend < MIN_NOTIONAL) return [];
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      // Bounce re-entry after a stop-out.
      if (stopPrice !== null && close * 10000n >= stopPrice * (10000n + STOP_BOUNCE_BPS)) {
        const spend = state.cash < FIRST_BUY_USDC ? state.cash : FIRST_BUY_USDC;
        if (spend < MIN_NOTIONAL) return [];
        stopPrice = null;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      // A rally is running and we are flat: go in full size and ride it.
      if (r3 !== null && r3 > SURGE_MIN_BPS) {
        const spend = state.cash < FULL_POSITION_USDC ? state.cash : FULL_POSITION_USDC;
        if (spend < MIN_NOTIONAL) return [];
        peak = close;
        surgeMode = true;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      return [];
    }

    // ---- holding --------------------------------------------------------
    traded = true;
    const positionValue = state.value(SYMBOL, qty, close);
    if (peak === null) peak = close;
    if (close > peak) peak = close;

    // A surge is running: suspend the take-profit and ride. Top the position
    // up to $1,000 if at least $250 of cash/room is available; otherwise ride
    // with what we hold. Either way, skip the exit checks on this bar.
    if (!surgeMode && r3 !== null && r3 > SURGE_MIN_BPS) {
      const room = FULL_POSITION_USDC > positionValue ? FULL_POSITION_USDC - positionValue : 0n;
      const spend = state.cash < room ? state.cash : room;
      if (spend >= MIN_ADD_USDC) {
        peak = close;
        surgeMode = true;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      peak = close;
      surgeMode = true;
      return [];
    }

    // Trailing exit: the rally turned, sell everything.
    if (surgeMode && close * 10000n <= peak * (10000n - TRAIL_DROP_BPS)) {
      surgeMode = false;
      peak = null;
      const order: SellInput = { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }

    // Stop-loss: -250 bps under the cost basis, sell everything.
    if (costBasis > 0n && positionValue * 10000n <= costBasis * (10000n - STOP_DOWN_BPS)) {
      stopPrice = close;
      surgeMode = false;
      peak = null;
      const order: SellInput = { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }

    // Take-profit: +100 bps over the cost basis, sell everything.
    if (!surgeMode && costBasis > 0n && positionValue * 10000n >= costBasis * (10000n + TP_UP_BPS)) {
      surgeMode = false;
      peak = null;
      const order: SellInput = { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }

    // Dip buy: -80 bps under the cost basis, $250 (or whatever cash is left).
    if (!surgeMode && costBasis > 0n && positionValue * 10000n <= costBasis * (10000n - DIP_DOWN_BPS)) {
      const spend = state.cash < DIP_BUY_USDC ? state.cash : DIP_BUY_USDC;
      if (spend >= MIN_NOTIONAL) {
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    return [];
  },
});
