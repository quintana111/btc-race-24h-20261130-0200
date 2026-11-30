// btc-race-24h-20261130-0200 — DRAFT v1
// Long-biased swing bot around a reference price (design hypothesis from the spec):
// buy $500 on the first tradeable bar; sell 30% of the position when the close is
// 40 bps above the reference; buy $250 when the close is 30 bps below the reference.
// The reference is the close at the last trade decision, so it ratchets with the market.
// No clock, no randomness, no network — pure bigint math on the closes seen so far.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 200;
const FIRST_BUY_USDC = 500_000_000n; // $500, in USDC raw units (1e6 per USDC)
const DIP_BUY_USDC = 250_000_000n; // $250
const SELL_FRAC_BPS = 3000n; // sell 30% of the position
const SELL_UP_BPS = 40n; // sell when close >= ref * 1.0040
const DIP_DOWN_BPS = 30n; // dip-buy when close <= ref * 0.9970
const MIN_NOTIONAL = 1_000_000n; // $1, in USDC raw units

let ref: bigint | null = null;
let decided = false;

await runBars({
  onBatch(state) {
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    const pos = state.positions.get(SYMBOL);
    const qty = pos?.qty ?? 0n;

    // First tradeable bar: buy $500 (or whatever cash is left, if less).
    if (!decided) {
      decided = true;
      ref = close;
      const spend = state.cash < FIRST_BUY_USDC ? state.cash : FIRST_BUY_USDC;
      if (spend < MIN_NOTIONAL) return [];
      const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }
    if (ref === null) ref = close;

    // Holding: take 30% off when the close is 40 bps above the reference.
    if (qty > 0n && close * 10000n >= ref * (10000n + SELL_UP_BPS)) {
      const sellQty = (qty * SELL_FRAC_BPS) / 10000n;
      if (sellQty > 0n && state.value(SYMBOL, sellQty, close) >= MIN_NOTIONAL) {
        ref = close;
        const order: SellInput = { side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    // Flat or holding: buy the dip when the close is 30 bps below the reference.
    if (close * 10000n <= ref * (10000n - DIP_DOWN_BPS)) {
      const spend = state.cash < DIP_BUY_USDC ? state.cash : DIP_BUY_USDC;
      if (spend >= MIN_NOTIONAL) {
        ref = close;
        const order: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
    }

    return [];
  },
});
