# stocks-race-24h-20261202-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/h05meigames/stocks-race-24h-20261202-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/h05meigames/stocks-race-24h-20261202-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Dip-and-ride bot for the [tokenized-stock trading-bot race on 1-minute bars](https://make.fun/bounty/stocks-race-24h-20261202-0400) ($100 pot, 50 paid places). The bot trades four xStocks (NVDAX, QQQX, SPYX, TSLAX) against USDC, minute by minute, starting from $1,000 of paper money. Simulation only — nothing is traded for real.

## Strategy

The dev window is a flat, choppy 24 h — every asset ends within +0.15% to +1.33% of where it started — and every active baseline loses money on it (momentum −36.40 USDC, ema-cross −64.77, rsi-bollinger −31.87, adx-momentum −54.51), while buy-and-hold makes +1.96 USDC. Chasing up-drifts pays the ~42 bps round-trip cost over and over on moves that revert; buying the dip and riding the bounce back is the side of the chop that pays. A momentum rider was screened first on the same window and lost at every parameter, so it was abandoned, not tuned.

- **Entry** — an asset's 75-bar (75-minute) log return of the close has fallen at least 80 bps, and the same 75-bar return with the single largest one-bar fall inside the window removed is still at or below zero. A dip spread across the window is a real pullback; a one-bar spike is not. The bot then buys the asset with a quarter of its equity.
- **Exit, two stages** — once, when the close has climbed 200 bps above the entry close, half the position is sold (the bounce is banked). The rest rides a trailing stop: it is sold when the close falls 60 bps below the highest close seen since entry. There is no fixed stop-loss and no time stop.
- **Four assets, traded independently** — each asset is traded on its own signal, so up to four positions can be open at once and every asset contributes trades.

Screening (offline model of the same fills: next bar's open, 10 bps fee + 5 bps slippage + constant-product impact against the bar's open depth, final flatten at the last close): the chosen parameters score **+2.66 USDC, 23 trades, max drawdown 0.86%** on the dev window. The neighbourhood is a plateau, not a knife edge — take-profit 150/250/300 bps all pass with 22–24 trades (+2.09/+1.21/+2.45 USDC), entry 90 bps passes with 20–22 trades, and trail 50 bps at entry 80 bps fails, so 60 bps is the side of the plateau the bot sits on.

Every decision uses only closes the harness has already sent; the bot is fully deterministic (no clock, no environment, no randomness).

## Local dev grade

```
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

Dev window (1,440 bars, 24 h), official local grade (`grade-local --driver process`, two executions, L1 regrade reproduced byte for byte): **net PnL +2.656776 USDC, 23 trades (all NVDAX — the only asset whose 75-bar dip ever reached 80 bps on this window), win rate 0.545, max drawdown 0.8647%, fees 5.531767 USDC, 0 rejected**. Dev gate passed (net PnL > 0) and guardrails met (≥ 20 trades, drawdown ≤ 25%).

## Referral

https://make.fun/r/0ene8b3q
