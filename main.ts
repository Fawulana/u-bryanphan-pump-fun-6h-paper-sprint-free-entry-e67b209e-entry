// Early-continuation scalper for the pump.fun 6H paper sprint (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is
// the kit's sdk/ts/makefun-bot.ts, vendored byte for byte. One buy per coin in its first slots
// (broad early buying + funded tape), whole-position exits on take-profit, stop-loss or a
// 10-slot time limit, plus a pace-based secondary tier that keeps the run above the 20-coin
// guardrail in a quiet window.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
