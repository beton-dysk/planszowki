// Game engine: a stack of named steps over plain-JSON state with a seeded RNG.
import type { Frame, Fx, GameEvent, LoggedEvent, Random, Rules, Seat, State } from "./types.js";

const MAX_AUTO_STEPS = 10_000;
/** Per move; tables keep events in memory. */
const MAX_EVENTS = 200;

/** Mulberry32 over `holder.rng`, so the RNG position is part of the holder. */
function randomOn(holder: { rng: number }): Random {
  const next = (): number => {
    const a = (holder.rng = (holder.rng + 0x6d2b79f5) | 0);
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  const shuffle = <T>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [items[i], items[j]] = [items[j] as T, items[i] as T];
    }
    return items;
  };
  return { next, int, shuffle };
}

export function createRandom(seed: number): Random {
  return randomOn({ rng: seed | 0 });
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function fxFor(state: State): Fx {
  return {
    ...randomOn(state),
    push(...frames) {
      if (state.result) return;
      for (let i = frames.length - 1; i >= 0; i--) state.stack.push(frames[i] as Frame);
    },
    end(result) {
      state.result = result;
      state.stack.length = 0;
    },
    emit(event, secret) {
      if (state.events.length >= MAX_EVENTS) throw new Error(`more than ${MAX_EVENTS} events in one move`);
      // A copy, so that later changes of the game data do not rewrite the past.
      state.events.push(clone(secret ? { event, secret } : { event }));
    },
  };
}

function top<D>(rules: Rules<D>, state: State<D>) {
  const frame = state.stack[state.stack.length - 1];
  if (!frame) throw new Error("empty stack without a result");
  const step = rules.frames[frame.kind];
  if (!step) throw new Error(`unknown step: ${frame.kind}`);
  return { frame, step };
}

/** Runs automatic steps until somebody has to decide or the game ends. */
function advance<D>(rules: Rules<D>, state: State<D>): State<D> {
  for (let count = 0; !state.result; count++) {
    if (count > MAX_AUTO_STEPS) throw new Error("rule loop: no decision and no result");
    const { frame, step } = top(rules, state);
    if ("options" in step) {
      if (step.options(state, frame).length) return state;
      state.stack.pop();
    } else {
      state.stack.pop();
      step.run(state, frame, fxFor(state));
    }
  }
  return state;
}

export function create<D>(rules: Rules<D>, players: number, seed: number): State<D> {
  const { min, max } = rules.meta.players;
  if (!Number.isInteger(players) || players < min || players > max) {
    throw new Error(`${rules.meta.id} needs ${min}-${max} players, got ${players}`);
  }
  const state: State<D> = { players, rng: seed | 0, stack: [], result: null, events: [], data: undefined as D };
  state.data = rules.setup(players, fxFor(state));
  advance(rules, state);
  // Only moves report events.
  state.events = [];
  return state;
}

export interface Pending<M> {
  seat: Seat;
  kind: string;
  options: M[];
}

/** The decision the game waits for, or null when it is over. */
export function pending<D, M>(rules: Rules<D, M>, state: State<D>): Pending<M> | null {
  if (state.result) return null;
  const { frame, step } = top(rules, state);
  if (!("options" in step)) throw new Error(`state is not advanced: ${frame.kind}`);
  if (frame.seat === undefined) throw new Error(`decision step without a seat: ${frame.kind}`);
  return { seat: frame.seat, kind: frame.kind, options: step.options(state, frame) };
}

/** Plays the pending option with the given index. Changes `state` in place and returns it. */
export function apply<D>(rules: Rules<D>, state: State<D>, index: number): State<D> {
  const decision = pending(rules, state);
  if (!decision) throw new Error("the game is over");
  const move = decision.options[index];
  if (move === undefined) throw new Error(`illegal move index: ${index}`);
  const { frame, step } = top(rules, state);
  if (!("options" in step)) throw new Error(`not a decision step: ${frame.kind}`);
  state.stack.pop();
  state.events = [];
  step.apply(state, frame, move, fxFor(state));
  return advance(rules, state);
}

/**
 * A copy of the position in which everything hidden from `seat`, including
 * future randomness, is re-drawn from `seed`. Used by bots and by the checks.
 */
export function determinize<D>(rules: Rules<D>, state: State<D>, seat: Seat, seed: number): State<D> {
  const copy = clone(state);
  const random = createRandom(seed);
  // Past events may hold secrets of other seats.
  copy.events = [];
  copy.rng = random.int(0x7fffffff);
  rules.determinize(copy, seat, random);
  return copy;
}

/** The events as one seat may see them. */
export function eventsFor(events: readonly LoggedEvent[], seat: Seat): GameEvent[] {
  return events.map(({ event, secret }) => (secret?.seats.includes(seat) ? { ...event, ...secret.data } : event));
}
