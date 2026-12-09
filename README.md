[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Fawulana/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Fawulana/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

# Launch-Continuation Scalper — Pump.fun 6H Paper Sprint

Deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` harness
(`pumpfun-forward-6h`, ranked by net PnL). Node 22, stdlib only, no network,
no randomness, no environment reads. Entrypoint: `main.ts` (run as
`node /bot/main.ts`); strategy in `strategy.ts`; the SDK shim is vendored at
`vendor/makefun-bot.ts`.

## What the dev data showed (24h window, 1,122 traded coins)

- The first pump lands immediately: median price is +17.6% one slot after
  creation; 52% of coins peak within 10 slots; the median coin ends the window
  back at 1.000x its create price. Waiting for a mature trend means buying the
  top and riding the retrace down.
- Early continuation is predictable at age ≤ 2 slots: coins with ≥ 5 distinct
  non-creator buyers, real SOL ≥ 5 and the creator not yet sold print another
  +15% over the next 30 slots 41% of the time (median forward peak +9.7%),
  versus 26% / +0.1% for the average coin.
- A round trip costs ~2.7% of stake (1.25% curve fee each way + tx fees) and
  stops gap through, so the trade only works with a high win rate, a fast
  exit, and no pyramiding (adds bought the top and cost ~0.7 SOL in testing).

## Strategy

- Watch every curve from its CreateEvent. In its first 3 slots, buy once (one
  tranche, never added to) when the opening tape shows broad, funded buying:
  ≥ 5 distinct non-creator buyers, ≥ 12 SOL bought, real SOL ≥ 5, price ≥ 1.1x
  create, creator not sold. Stake 0.5 SOL, capped at 1% of real reserve.
- Exit whole on the first of: +15% take-profit, −12% stop-loss, or a 10-slot
  time limit; also exit if the creator sells while held.
- Guardrail pacing: the run needs ≥ 20 coins with a round trip. When coins
  traded lag 6/hour of elapsed block time, a cheaper secondary tier opens
  (≥ 5 SOL bought, ≥ 3 buyers, real SOL ≥ 3, 0.05 SOL stake) until the pace is
  caught up, never taking the last open position slot.

## Dev results (kit's local sim engine, same numbers as the pilot backtests)

| Entry | Net PnL (SOL) | Fills | Coins | Trips | Wins | Max DD |
|---|---:|---:|---:|---:|---:|---:|
| This bot (defaults) | **+0.112** | 306 | 153 | 153 | 59 | 0.029 |
| Sniper pilot (default) | −0.489 | 848 | 354 | 354 | 45 | 0.053 |
| Momentum pilot (default) | −9.387 | 410 | 48 | 80 | 5 | 0.950 |
| Reversion pilot (default) | −4.016 | 2,316 | 198 | 424 | 111 | 0.489 |
| Hold cash | 0.000 | 0 | 0 | 0 | — | 0.000 |

Robustness: no-failed-tx variant +0.098 SOL; first 6h of the dev window +0.051
SOL with 36 coins (above the 20-coin bar); best coin +0.176 SOL, net
ex-best −0.064 SOL — the profit rides on a few fat-tail runners, so the
6h final window is a coin flip around breakeven with positive skew. All
figures are from the kit's local sim engine on the bundled dev window.
Determinism verified: two full sim runs produce byte-identical action logs
(63,369 batches, sha 07673af0e93de30f6f440bb0c4eea26974dd69c5590172ca00c61685851b6660),
and `main.ts` returns identical replies over stdio twice.
