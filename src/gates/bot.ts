// Bot gate: a flat Monte Carlo bot plays the game against random players, all
// inside the sandbox. It reports how the games went and fails only on clearly
// broken results.
import type { Meta, Result } from "../core/types.js";
import { Sandbox, SandboxError } from "../sandbox/sandbox.js";
import { BundleError, bundleSource } from "./bundle.js";
import { aborted, failure, validMeta, type GateFailure } from "./run.js";

export interface BotOptions {
  /** Games to play, cycling through the player counts and the seat of the bot. */
  games?: number;
  /** Random games the bot plays out before each of its moves. */
  playouts?: number;
  /** A game with more decisions than this did not end. */
  maxDecisions?: number;
  /** Deadline of loading and of each decision. */
  timeoutMs?: number;
  /** No new decision starts after this; unfinished games are then dropped. */
  totalMs?: number;
}

export interface BotReport {
  /** Games played to a result or to `maxDecisions`; fewer than asked when time ran out. */
  games: number;
  /** Mean share of the win that the bot got, from 0 to 1. */
  winRate: number;
  /** Mean number of decisions in a game. */
  averageLength: number;
  /** Games that the rules cut off with `result.capped`. */
  capped: number;
  /** Games without a result after `maxDecisions`. */
  unfinished: number;
}

export type BotResult = { ok: true; report: BotReport } | { ok: false; failure: GateFailure; report?: BotReport };

/** Below this, the same seat winning or no game ending may well be chance. */
const MIN_SEAT_GAMES = 6;
const MIN_ENDING_GAMES = 3;

interface Played {
  players: number;
  botSeat: number;
  decisions: number;
  result: Result | null;
}

function summarise(played: Played[]): BotReport {
  const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
  return {
    games: played.length,
    winRate: mean(
      played.map(({ result, botSeat }) => (result?.winners.includes(botSeat) ? 1 / result.winners.length : 0)),
    ),
    averageLength: mean(played.map((g) => g.decisions)),
    capped: played.filter((g) => g.result?.capped).length,
    unfinished: played.filter((g) => !g.result).length,
  };
}

/** What is clearly broken about the games, or null. */
function broken(played: Played[]): string | null {
  const { games, capped, unfinished } = summarise(played);
  if (capped + unfinished === games && (unfinished > 0 || games >= MIN_ENDING_GAMES)) {
    return `games never end: ${unfinished} without a result and ${capped} capped out of ${games}`;
  }
  // Only a sole winner counts, so that cooperative games can always be won or lost.
  const contested = played.filter((g) => g.players > 1);
  const seat = contested[0]?.result?.winners[0];
  const always = contested.every(({ result }) => result?.winners.length === 1 && result.winners[0] === seat);
  // The bot has to have sat elsewhere too, or it may just be good.
  if (contested.length >= MIN_SEAT_GAMES && always && contested.some((g) => g.botSeat !== seat)) {
    return `seat ${seat} won all ${contested.length} games`;
  }
  return null;
}

export async function runBot(
  source: string,
  { games = 12, playouts = 8, maxDecisions = 2000, timeoutMs = 20_000, totalMs = 180_000 }: BotOptions = {},
): Promise<BotResult> {
  const deadline = Date.now() + totalMs;
  let script: string;
  try {
    script = await bundleSource(source);
  } catch (error) {
    if (error instanceof BundleError) return failure("bundle", error.message);
    throw error;
  }
  const sandbox = new Sandbox(script, { timeoutMs });

  let meta: Meta;
  try {
    meta = await sandbox.meta();
  } catch (error) {
    if (!(error instanceof SandboxError)) throw error;
    return failure(aborted(error, "load"), error.message);
  }
  if (!validMeta(meta)) return failure("meta", "meta is invalid", { fn: "meta" });

  const played: Played[] = [];
  const counts = meta.players.max - meta.players.min + 1;
  play: for (let game = 0; game < games; game++) {
    const players = meta.players.min + (game % counts);
    // Moves on by one each time the player counts start over.
    const botSeat = (Math.floor(game / counts) + game) % players;
    const seed = game + 1;
    const moves: number[] = [];
    const fail = (gate: GateFailure["gate"], message: string, fn: string | null = null) =>
      failure(gate, message, { players, seed, moves, fn });
    try {
      let state = await sandbox.create(players, seed);
      while (!state.result && moves.length < maxDecisions) {
        // The sandbox runs on this thread; let the server answer between decisions.
        await new Promise((resolve) => setImmediate(resolve));
        if (Date.now() > deadline) break play;
        const step = await sandbox.botStep(state, botSeat, seed * 4099 + moves.length, playouts);
        if ("failure" in step) return fail(step.failure.gate, step.failure.message, step.failure.fn);
        state = step.state;
        moves.push(step.index);
      }
      played.push({ players, botSeat, decisions: moves.length, result: state.result });
    } catch (error) {
      if (!(error instanceof SandboxError)) throw error;
      return fail(aborted(error, "error"), error.message);
    }
  }

  if (!played.length && games > 0) return failure("timeout", `no game ended within ${totalMs} ms`);
  const report = summarise(played);
  const problem = broken(played);
  return problem ? { ...failure("bot", problem), report } : { ok: true, report };
}
