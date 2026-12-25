// The trusted half of a generated game's script. It runs inside QuickJS next to
// the untrusted rules: no Node or browser APIs.
import { CheckError, checkGameOnce, type CheckGate } from "../core/check.js";
import { apply, create, pending } from "../core/core.js";
import type { Fx, Rules, State, Step } from "../core/types.js";

export type SandboxGate = CheckGate | "error" | "memory";

/** What the `check` operation returns when a game fails. */
export interface SandboxFailure {
  gate: SandboxGate;
  message: string;
  fn: string | null;
  moves: number[];
}

type Note = (text: string) => void;

const MESSAGE_LENGTH = 300;

/**
 * Freezes every built-in, so that the untrusted code cannot change what this file
 * relies on. Freezing the global object does not fully hold: QuickJS lets
 * `Object.defineProperty` rewrite its properties anyway. That is why `bundle.ts`
 * gives the trusted code its own bindings of the built-ins it names.
 */
function lockdown(): void {
  const seen = new Set<unknown>([globalThis]);
  const queue: object[] = [];
  const add = (value: unknown): void => {
    if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) return;
    seen.add(value);
    queue.push(value);
  };
  const addProperties = (object: object): void => {
    for (const key of Reflect.ownKeys(object)) {
      const property = Reflect.getOwnPropertyDescriptor(object, key)!;
      add(property.value);
      add(property.get);
      add(property.set);
    }
  };
  addProperties(globalThis);
  // Built-ins that no global property leads to.
  const hidden: unknown[] = [
    [][Symbol.iterator](),
    new Map()[Symbol.iterator](),
    new Set()[Symbol.iterator](),
    ""[Symbol.iterator](),
    "".matchAll(/./g),
    function* () {},
    async function () {},
    async function* () {},
  ];
  hidden.forEach(add);
  for (let object = queue.pop(); object; object = queue.pop()) {
    add(Object.getPrototypeOf(object));
    addProperties(object);
    Object.freeze(object);
  }
  Object.freeze(globalThis);
}

function assertRules(value: unknown): asserts value is Rules {
  const rules = value as Partial<Rules> | undefined;
  const functions = [rules?.setup, rules?.view, rules?.determinize, rules?.invariants];
  if (typeof rules?.meta !== "object" || typeof rules.frames !== "object" || functions.some((f) => typeof f !== "function")) {
    throw new Error("the module must export `rules` with meta, setup, frames, view, determinize and invariants");
  }
}

interface Trace {
  /** The rules function running now, or the one that threw. */
  current: string | null;
  /** The last function that changed the state. */
  mutator: string | null;
  /** The last function that emitted an event. */
  emitter: string | null;
}

/** The same rules, recording which function is at work. */
function traced(rules: Rules, trace: Trace, note: Note | undefined): Rules {
  const run = <T>(name: string, work: () => T): T => {
    trace.current = name;
    note?.(`f${name}`);
    // No `finally`: after a throw the name of the culprit has to stay.
    const value = work();
    trace.current = null;
    return value;
  };
  const mutate = <T>(name: string, fx: Fx, work: (fx: Fx) => T): T => {
    trace.mutator = name;
    const watched: Fx = {
      ...fx,
      emit(event, secret) {
        trace.emitter = name;
        fx.emit(event, secret);
      },
    };
    return run(name, () => work(watched));
  };
  const frames: Rules["frames"] = {};
  for (const [kind, step] of Object.entries(rules.frames as Record<string, Step<any, any>>)) {
    frames[kind] =
      "options" in step
        ? {
            options: (state, frame) => run(`options:${kind}`, () => step.options(state, frame)),
            apply: (state, frame, move, fx) =>
              mutate(`apply:${kind}`, fx, (watched) => step.apply(state, frame, move, watched)),
          }
        : { run: (state, frame, fx) => mutate(`run:${kind}`, fx, (watched) => step.run(state, frame, watched)) };
  }
  return {
    meta: rules.meta,
    frames,
    setup: (players, fx) => mutate("setup", fx, (watched) => rules.setup(players, watched)),
    view: (state, seat) => run("view", () => rules.view(state, seat)),
    determinize: (state, seat, random) => run("determinize", () => rules.determinize(state, seat, random)),
    invariants: (state) => run("invariants", () => rules.invariants(state)),
  };
}

function describe(error: unknown, trace: Trace, moves: number[]): SandboxFailure {
  let message = "unknown error";
  try {
    // QuickJS throws null when there is no memory even for the error.
    message = error === null ? "out of memory" : String((error as Error)?.message ?? error);
  } catch {
    // A thrown value that cannot be turned into text.
  }
  message = message.slice(0, MESSAGE_LENGTH);
  if (error instanceof CheckError) {
    const fallback = error.gate === "events" ? (trace.emitter ?? trace.mutator) : trace.mutator;
    return { gate: error.gate, message, fn: error.fn ?? fallback, moves };
  }
  const gate: SandboxGate = message.startsWith("rule loop")
    ? "terminates"
    : message.includes("events in one move")
      ? "events"
      : message.includes("out of memory")
        ? "memory"
        : "error";
  return { gate, message, fn: trace.current ?? trace.mutator, moves };
}

/**
 * Entry point of the script. `load` runs the untrusted module and returns its
 * exports; it is called only after the sandbox is locked down. Returns the function
 * that the host calls: it is never a global, so the module cannot replace it.
 */
export function lab(load: () => { rules?: unknown }): (op: string, args: string) => string {
  const host = globalThis as Record<string, unknown>;
  const note = host.__note as Note | undefined;
  delete host.__note;
  delete host.__lab;

  let rules: Rules;
  const operations: Record<string, (...args: any[]) => unknown> = {
    meta: () => rules.meta,
    create: (players: number, seed: number) => create(rules, players, seed),
    pending: (state: State) => pending(rules, state),
    apply: (state: State, index: number) => apply(rules, state, index),
    view: (state: State, seat: number) => rules.view(state, seat),
    check(players: number, seed: number, maxDecisions: number): SandboxFailure | null {
      const trace: Trace = { current: null, mutator: null, emitter: null };
      const moves: number[] = [];
      try {
        checkGameOnce(traced(rules, trace, note), players, seed, maxDecisions, (index) => {
          moves.push(index);
          note?.(`m${index}`);
        });
        return null;
      } catch (error) {
        return describe(error, trace, moves);
      }
    },
  };
  lockdown();

  const exports = load();
  assertRules(exports.rules);
  rules = exports.rules;
  return (op, args) => JSON.stringify(operations[op]!(...JSON.parse(args)));
}
