// The rules contract. See docs/contract.md.
// This directory runs inside QuickJS: no Node or browser APIs.

/** Player index, 0 .. players - 1. */
export type Seat = number;

/** A named step on the stack. The top of the stack is the last element. */
export interface Frame {
  kind: string;
  /** Who decides. Required for decision steps. */
  seat?: Seat;
  /** Plain JSON parameters of the step. */
  data?: unknown;
}

export interface Result {
  /** Empty means nobody won. */
  winners: Seat[];
  scores?: number[];
  /** The game was cut off by a turn limit. */
  capped?: boolean;
}

/**
 * Something that happened during a move, for display. Plain JSON.
 * A piece that travels is `type: "move"` with `from` and `to`.
 */
export interface GameEvent {
  type: string;
  /** Who did it. */
  seat?: Seat;
  /** Zone names of the game, e.g. "deck" or "hand:1". */
  from?: string;
  to?: string;
  [key: string]: unknown;
}

/** Fields of an event that only the listed seats may see. */
export interface Secret {
  seats: Seat[];
  data: Record<string, unknown>;
}

export interface LoggedEvent {
  event: GameEvent;
  secret?: Secret;
}

/** The whole position. Plain JSON only, so it can be copied, stored and compared. */
export interface State<D = unknown> {
  players: number;
  /** Seeded RNG position. */
  rng: number;
  stack: Frame[];
  result: Result | null;
  /** What happened during the latest move; never send it to a seat unfiltered (see `eventsFor`). */
  events: LoggedEvent[];
  /** Game-specific data. */
  data: D;
}

export interface Random {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [0, n). */
  int(n: number): number;
  /** Shuffles in place and returns the same array. */
  shuffle<T>(items: T[]): T[];
}

/** What rules may do besides changing `state.data`. Randomness comes from the state's RNG. */
export interface Fx extends Random {
  /** Schedules steps; the first argument runs first. */
  push(...frames: Frame[]): void;
  /** Finishes the game and clears the stack. */
  end(result: Result): void;
  /** Reports what happened. Everybody sees `event`; the seats of `secret` also get `secret.data`. */
  emit(event: GameEvent, secret?: Secret): void;
}

// M is the move type: any plain JSON value.
export interface DecisionStep<D, M> {
  /** Legal moves. An empty list skips the step. Must not change the state. */
  options(state: State<D>, frame: Frame): M[];
  apply(state: State<D>, frame: Frame, move: M, fx: Fx): void;
}

export interface AutoStep<D> {
  run(state: State<D>, frame: Frame, fx: Fx): void;
}

export type Step<D, M> = DecisionStep<D, M> | AutoStep<D>;

export interface Meta {
  /** Same as the game's directory name. */
  id: string;
  /** Polish, shown to players. */
  title: string;
  /** Polish, shown to players. */
  description: string;
  players: { min: number; max: number };
}

export interface Rules<D = any, M = any, V = unknown> {
  meta: Meta;
  /** Returns the initial game data and pushes the first step. */
  setup(players: number, fx: Fx): D;
  /** Every step kind that can appear on the stack. */
  frames: Record<string, Step<D, M>>;
  /** What one seat is allowed to see. */
  view(state: State<D>, seat: Seat): V;
  /**
   * Re-deals, in place, everything `seat` cannot see into another arrangement
   * that is consistent with what it does see. Does nothing without hidden information.
   */
  determinize(state: State<D>, seat: Seat, random: Random): void;
  /** Returns a description of the first broken rule of the position, or null. */
  invariants(state: State<D>): string | null;
}

/** What a scenario test gets. It runs in the sandbox next to the rules. */
export interface ScenarioKit<D = any, M = any, V = any> {
  /** A new game at its first decision. The test may then edit the state, e.g. `state.data`. */
  start(players: number, seed?: number): State<D>;
  /** The decision the game waits for, or null when it is over. */
  pending(state: State<D>): { seat: Seat; kind: string; options: M[] } | null;
  /** Plays the first legal move that `choose` accepts, changing the state; fails when there is none. */
  play(state: State<D>, choose: (move: M) => boolean): void;
  view(state: State<D>, seat: Seat): V;
  /** Fails the test with `message` unless `condition` holds. A test must assert at least once. */
  assert(condition: unknown, message: string): void;
}

/** A scenario test is a module that exports `scenario`, one of these. */
export type ScenarioTest<D = any, M = any, V = any> = (kit: ScenarioKit<D, M, V>) => void;
