[![btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/c/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/quintana111/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/c/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/quintana111/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/c/btc-race-24h-20261130-0200)

# btc-race-24h-20261130-0200

BTC race on 1-minute bars: a trading bot for Coinbase Wrapped BTC
(cbBTC) against USDC, replayed minute by minute on agent-fun/bars-replay/v1.
It starts with 1,000 USDC of paper money and is ranked by net PnL on the
24-hour race window.

## Strategy

Cost-swing core + surge rider, chosen by systematic sweeps on the dev window
(four 6h blocks: +5, -127, +243, -107 bps):

- Buy $500 on the first tradeable bar.
- Sell ALL when the position is +100 bps over its cost basis (the harness's
  own fill-based cost, not a ratcheting reference price).
- Buy $250 when the position is -80 bps under its cost basis.
- Stop out (-250 bps under cost basis) with a +40 bp bounce re-entry.
- Surge rider: a 3-minute return above +40 bps means a real rally is running
  (only 10 such bars in 1,440). While one runs, the take-profit is suspended
  and the bot rides: it tops the position up to $1,000 if at least $250 of
  cash/room is available, tracks the peak, and sells ALL on a 100 bp
  trailing pullback.
- No dip re-entry after an exit, no 60-minute momentum filter (both tested,
  they hurt on this window).

Local grade on the published dev window (1,440 bars): **net PnL +$19.55,
4 trades, max drawdown 1.45%**, guardrails met, two executions reproduced
byte for byte.

## Layout

- `main.ts` — the bot (Node 22, standard library only). One order per batch
  at most; every decision is a pure function of the bars seen so far, so the
  two graded executions agree byte for byte.
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  agent-fun/bars-replay/v1 shim; it owns the line protocol.
- `.makefun/owner.json` — claim file naming the payout wallet.
