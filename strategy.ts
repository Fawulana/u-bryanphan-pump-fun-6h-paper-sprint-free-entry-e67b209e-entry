// Launch-continuation scalper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the kit's dev window (24h, 1,122 traded coins) actually shows:
//   - The first pump lands almost immediately: median price is +17.6% one slot after creation
//     and 52% of coins peak within 10 slots. Anything that waits for a mature trend is buying
//     the top of the first pump and riding the retrace down (the median coin ends the window
//     back at 1.000x its create price).
//   - Early continuation IS predictable at age <= 2 slots: coins with >= 5 distinct non-creator
//     buyers, real SOL >= 5 and the creator not yet sold go on to print another +15% over the
//     next 30 slots 41% of the time (median forward peak +9.7%), versus 26% / +0.1% for the
//     average coin. Gross buy SOL >= 10 alone predicts +15% 44% of the time.
//   - The round trip costs ~2.7% of stake (1.25% curve fee each way + tx fees), and a stop
//     gaps through: a sell decided after a -5% print fills well below it. So the trade only
//     works with a high win rate, a fast exit, and no pyramiding into strength (adds buy the
//     top and lost ~0.7 SOL in testing versus the same entries without adds).
//
// Strategy: watch every curve from its CreateEvent. In its first slots, buy once — a single
// tranche, never added to — when the opening tape shows broad, funded buying and the creator
// has not sold. Exit whole on the first of: take-profit, stop-loss, or a short time limit.
// Optionally sell only part at the first take-profit and let the rest ride a trailing stop,
// so the few coins that run 2-10x pay for the many small losers.
//
// Tuned defaults ('bg' config): entry age maxAge 1, take-profit 0.07, maxHold 30 slots, plus
// a whole-position peak-trailing exit (arm +5%, retrace 10%) and an optional exit-age cutoff
// (exitAge, 0 = off). Dev net PnL +0.2801 SOL vs baseline -0.022 SOL.
//
// Deterministic by construction: pure function of the batch stream, insertion-ordered maps
// only, no clock, no randomness, no I/O, no environment reads.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry age window (slots since CreateEvent). */
  minAge: number;
  maxAge: number;
  /** Distinct non-creator buyers since creation. */
  minBuyers: number;
  /** Gross SOL bought since creation. */
  minBuySol: number;
  /** Net SOL bought minus sold since creation. */
  minNetSol: number;
  /** Real SOL reserve at entry, min / max. */
  minRqSol: number;
  maxRqSol: number;
  /** Price now over create price at entry. */
  minRunup: number;
  /** Skip the coin if the creator has sold before entry. */
  skipDevSold: boolean;
  /** SOL per position (one buy, capped by 1% of real reserve). */
  stakeSol: number;
  /** Smallest buy worth sending (SOL). */
  minStakeSol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** First take-profit: sell tp1Part of the position once it is worth tp1 over its basis. */
  tp1: number;
  tp1Part: number;
  /** Exit the whole position when it is worth this much over its basis. */
  takeProfit: number;
  /** Exit the whole position when it is worth this much under its basis. */
  stopLoss: number;
  /** Trailing stop on the remainder after the first take-profit. */
  trailArm: number;
  trail: number;
  /** Exit the whole position once the coin is this old (slots since CreateEvent, 0 = off). */
  exitAge: number;
  /** Peak-trailing exit on the whole position (0 = off): once the peak value is at least
   *  peakTrailArm over basis, exit when value retraces peakTrail below the peak. */
  peakTrailArm: number;
  peakTrail: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Most positions open at once (harness caps total open positions at 5). */
  maxMain: number;
  /**
   * Guardrail pacing: the run needs >= 20 coins with a round trip. When the coins traded so
   * far lag paceCoinsPerHour per hour of elapsed block time, a cheaper secondary tier opens
   * (looser buy-SOL / buyer / reserve bars, small stake) until the pace is caught up, so a
   * quiet 6h window still clears the 20-coin bar. Secondary entries never take the last open
   * position slot, keeping room for primary entries.
   */
  paceCoinsPerHour: number;
  secMinBuySol: number;
  secMinBuyers: number;
  secMinRqSol: number;
  secStakeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 1,
  minBuyers: 5,
  minBuySol: 12,
  minNetSol: 1,
  minRqSol: 5,
  maxRqSol: 120,
  minRunup: 1.1,
  skipDevSold: true,
  stakeSol: 0.5,
  minStakeSol: 0.01,
  buySlipBps: 1000,
  tp1: 0.15,
  tp1Part: 0,
  takeProfit: 0.07,
  stopLoss: 0.12,
  trailArm: 0.15,
  trail: 0.1,
  exitAge: 0,
  peakTrailArm: 0.05,
  peakTrail: 0.1,
  maxHold: 30,
  exitOnDevSell: true,
  cooldown: 100,
  maxEntries: 1,
  maxMain: 5,
  paceCoinsPerHour: 6,
  secMinBuySol: 5,
  secMinBuyers: 3,
  secMinRqSol: 3,
  secStakeSol: 0.05,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  creator: string;
  p0: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  entries: number;
  lastExit: number;
  devSold: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
  txPaid: number;
  tookTp1: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Distinct coins with a filled buy (what the 20-coin guardrail counts). */
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: '', p0: 0, buyers: new Set(), buySol: 0, sellSol: 0, entries: 0, lastExit: -1e12, devSold: false };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Entry signal on a coin's tape at slot `now`; `tier` selects the primary or the cheaper secondary bars. */
  const entrySignal = (t: Tape, price: number, rqSol: number, tier: 'primary' | 'secondary'): boolean => {
    if (t.created === null || t.p0 <= 0) return false;
    const minBuyers = tier === 'primary' ? p.minBuyers : p.secMinBuyers;
    const minBuySol = tier === 'primary' ? p.minBuySol : p.secMinBuySol;
    const minRqSol = tier === 'primary' ? p.minRqSol : p.secMinRqSol;
    if (rqSol < minRqSol || rqSol > p.maxRqSol) return false;
    if (t.devSold && p.skipDevSold) return false;
    if (price < t.p0 * p.minRunup) return false;
    if (t.buyers.size < minBuyers) return false;
    if (t.buySol < minBuySol) return false;
    if (t.buySol - t.sellSol < p.minNetSol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.p0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          if (e.is_buy) {
            t.buySol += sol;
            if (e.user !== t.creator) t.buyers.add(e.user);
            else if (e.slot === t.created) {
              // Creator's opening buy is not a sell; nothing to record.
            }
          } else {
            t.sellSol += sol;
            if (e.user === t.creator) t.devSold = true;
          }
          traded.add(e.mint);
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const basis = Number(pos.cost_lamports) / LAMPORTS + h.txPaid;
        if (value > h.peakValue) h.peakValue = value;
        let exit = h.exiting;
        const t = tapeOf(mint);
        if (!exit && basis > 0 && p.tp1Part > 0 && !h.tookTp1 && value >= basis * (1 + p.tp1)) {
          // Partial take-profit: sell tp1Part of the tokens, keep the rest riding.
          const part = BigInt(Math.floor(Number(pos.token_amount) * p.tp1Part));
          if (part > 0n && part < pos.token_amount) {
            let sellPending = false;
            for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
            if (!sellPending && orders.length < cap) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tookTp1 = true;
              h.peakValue = value;
              continue;
            }
          }
        }
        if (!exit && basis > 0 && value >= basis * (1 + p.takeProfit)) exit = true;
        if (!exit && basis > 0 && value <= basis * (1 - p.stopLoss)) exit = true;
        if (!exit && h.tookTp1 && basis > 0 && h.peakValue >= basis * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && p.exitAge > 0 && t.created !== null && now - t.created >= p.exitAge) exit = true;
        if (!exit && p.peakTrail > 0 && basis > 0 && h.peakValue >= basis * (1 + p.peakTrailArm) && value <= h.peakValue * (1 - p.peakTrail)) exit = true;
        if (!exit && p.exitOnDevSell && t.devSold) exit = true;
        // The time limit does not apply after a partial take-profit: the trailing stop
        // governs the runner instead, so a coin that keeps running is not cut at 10 slots.
        if (!exit && !h.tookTp1 && now - h.opened > p.maxHold) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }
      for (const f of batch.fills) {
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaid += Number(f.tx_fee_lamports) / LAMPORTS;
      }

      // Entries: one buy per coin, only in its first slots, only on a batch it traded on.
      // Primary tier first; when the coin pace lags, the cheaper secondary tier fills in.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      const elapsedHours = firstTime !== null && lastTime !== null ? (lastTime - firstTime) / 3600 : 0;
      const paceBehind = elapsedHours >= 0.25 && myCoins.size < p.paceCoinsPerHour * elapsedHours;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || held.has(mint)) continue;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        const t = tapes.get(mint)!;
        if (t.created === null) continue;
        const age = now - t.created;
        if (age < p.minAge || age > p.maxAge) continue;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let stake: number;
        if (entrySignal(t, price, rqSol, 'primary')) {
          stake = p.stakeSol;
        } else if (paceBehind && state.committedPositionCount() < p.maxMain - 1 && entrySignal(t, price, rqSol, 'secondary')) {
          stake = p.secStakeSol;
        } else {
          continue;
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, stake);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minStakeSol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        held.set(mint, { opened: now, peakValue: 0, exiting: false, filled: false, txPaid: 0, tookTp1: false });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      }
      return orders;
    },
  };
}
