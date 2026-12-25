// Generic checks that every rules module has to pass. See docs/contract.md.
import { apply, clone, create, createRandom, determinize, eventsFor, pending } from "./core.js";
import type { Rules, State } from "./types.js";

export interface CheckOptions {
  /** Random games per player count. */
  games?: number;
  /** A game with more decisions than this does not terminate. */
  maxDecisions?: number;
}

/** Other arrangements of the hidden information tried for every move and seat. */
const EVENT_SAMPLES = 3;

function fail(message: string): never {
  throw new Error(message);
}

/** True when a JSON round trip keeps the value as it is. */
function isPlainJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return Array.from(value).every(isPlainJson);
  if (typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Object.values(value).every(isPlainJson);
}

function checkPosition(rules: Rules, state: State, seed: number): void {
  if (!isPlainJson(state)) fail("state is not plain JSON");
  const before = JSON.stringify(state);
  const broken = rules.invariants(state);
  if (broken) fail(`invariant: ${broken}`);

  const decision = pending(rules, state);
  const options = JSON.stringify(decision?.options);
  for (let seat = 0; seat < state.players; seat++) {
    const view = JSON.stringify(rules.view(state, seat));
    const other = determinize(rules, state, seat, seed + seat);
    const brokenOther = rules.invariants(other);
    if (brokenOther) fail(`invariant after determinize for seat ${seat}: ${brokenOther}`);
    if (JSON.stringify(rules.view(other, seat)) !== view) fail(`hidden information leaks into the view of seat ${seat}`);
    if (decision?.seat === seat && JSON.stringify(pending(rules, other)?.options) !== options) {
      fail(`hidden information leaks into the options of seat ${seat}`);
    }
  }
  if (JSON.stringify(state) !== before) fail("view, options, invariants or determinize changed the state");
}

/**
 * Events must not tell a seat more than its view does: when the same move in two positions
 * that look alike to the seat leads to views that look alike, the events must match too.
 */
function checkEvents(rules: Rules, state: State, index: number, seed: number): void {
  const decision = pending(rules, state)!;
  const move = JSON.stringify(decision.options[index]);
  const next = apply(rules, clone(state), index);
  if (next.events.some((e) => e.secret?.seats.some((s) => !Number.isInteger(s) || s < 0 || s >= state.players))) {
    fail("a secret event is for somebody who is not a seat");
  }
  for (let seat = 0; seat < state.players; seat++) {
    const view = JSON.stringify(rules.view(next, seat));
    const events = JSON.stringify(eventsFor(next.events, seat));
    for (let sample = 0; sample < EVENT_SAMPLES; sample++) {
      const other = determinize(rules, state, seat, seed + seat + sample * 7919);
      // The same move may not exist there, e.g. when it plays a card that was re-dealt.
      const otherIndex = pending(rules, other)!.options.findIndex((o) => JSON.stringify(o) === move);
      if (otherIndex < 0) continue;
      apply(rules, other, otherIndex);
      if (JSON.stringify(rules.view(other, seat)) !== view) continue;
      if (JSON.stringify(eventsFor(other.events, seat)) !== events) {
        fail(`hidden information leaks into the events of seat ${seat}`);
      }
    }
  }
}

/** Plays one random game, checking every position, then replays it. */
function checkGameOnce(rules: Rules, players: number, seed: number, maxDecisions: number): void {
  const random = createRandom(seed * 31 + players);
  const state = create(rules, players, seed);
  const moves: number[] = [];
  checkPosition(rules, state, seed);
  while (!state.result) {
    if (moves.length >= maxDecisions) fail(`no result after ${maxDecisions} decisions`);
    const index = random.int(pending(rules, state)!.options.length);
    moves.push(index);
    checkEvents(rules, state, index, seed + moves.length * 16);
    apply(rules, state, index);
    checkPosition(rules, state, seed + moves.length * 16);
  }
  if (state.result.winners.some((w) => !Number.isInteger(w) || w < 0 || w >= players)) fail("winner is not a seat");

  const replay = create(rules, players, seed);
  for (const index of moves) apply(rules, replay, index);
  if (JSON.stringify(replay) !== JSON.stringify(state)) fail("same seed and moves gave a different state");
}

/** Returns the failures, at most one per player count. An empty list means the game passed. */
export function checkGame(rules: Rules, { games = 50, maxDecisions = 2000 }: CheckOptions = {}): string[] {
  const { min, max } = rules.meta.players;
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) {
    return [`${rules.meta.id}: invalid player range ${min}-${max}`];
  }
  const failures: string[] = [];
  for (let players = min; players <= max; players++) {
    for (let seed = 1; seed <= games; seed++) {
      try {
        checkGameOnce(rules, players, seed, maxDecisions);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${rules.meta.id}, ${players} players, seed ${seed}: ${message}`);
        break;
      }
    }
  }
  return failures;
}
