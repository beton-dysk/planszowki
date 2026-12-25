// Gates for a generated game: it is bundled, loaded and checked inside the
// sandbox. The host only ever handles its source as text and its answers as JSON.
import type { Meta } from "../core/types.js";
import { Sandbox, SandboxError } from "../sandbox/sandbox.js";
import { BundleError, bundleSource } from "./bundle.js";
import type { SandboxGate } from "./harness.js";

export type Gate = SandboxGate | "bundle" | "load" | "meta" | "timeout" | "scenario" | "bot";

export interface GateFailure {
  gate: Gate;
  /** Short, English except for texts that come from the game. */
  message: string;
  /** Null when the failure does not belong to one game. */
  players: number | null;
  seed: number | null;
  /** Indexes into the options of each decision, up to the failing one. */
  moves: number[];
  /** The rules function at fault, e.g. `view` or `apply:play`; null when unknown. */
  fn: string | null;
}

export type GateReport =
  /** `script` plays the game: `new Sandbox(script)`. */
  { ok: true; script: string; meta: Meta } | { ok: false; failure: GateFailure };

export interface GateOptions {
  /** Random games per player count. */
  games?: number;
  maxDecisions?: number;
  /** Deadline of loading and of each game. */
  timeoutMs?: number;
  /** Deadline of the whole run. */
  totalMs?: number;
}

const MAX_PLAYERS = 10;

export function failure(gate: Gate, message: string, details: Partial<GateFailure> = {}): { ok: false; failure: GateFailure } {
  return {
    ok: false,
    failure: { gate, message: message.slice(0, 300), players: null, seed: null, moves: [], fn: null, ...details },
  };
}

/** The gate for a call that the sandbox had to abort. */
export function aborted(error: SandboxError, otherwise: Gate): Gate {
  if (/interrupted/.test(error.message)) return "timeout";
  return /out of memory|^null$|Aborted|memory access/.test(error.message) ? "memory" : otherwise;
}

export function validMeta(meta: Meta): boolean {
  const { id, title, description, players } = meta ?? {};
  return (
    typeof id === "string" &&
    /^[a-z0-9-]{1,40}$/.test(id) &&
    typeof title === "string" &&
    title.length > 0 &&
    title.length <= 100 &&
    typeof description === "string" &&
    description.length <= 1000 &&
    Number.isInteger(players?.min) &&
    Number.isInteger(players?.max) &&
    players.min >= 1 &&
    players.max >= players.min &&
    players.max <= MAX_PLAYERS
  );
}

/** Checks the source of a generated game and reports the first failure. */
export async function runGates(
  source: string,
  // A game of a Splendor-like source takes about 4 s on the NAS, hence the few games and long deadlines.
  { games = 10, maxDecisions = 2000, timeoutMs = 20_000, totalMs = 300_000 }: GateOptions = {},
): Promise<GateReport> {
  const deadline = Date.now() + totalMs;
  let script: string;
  try {
    script = await bundleSource(source);
  } catch (error) {
    if (error instanceof BundleError) return failure("bundle", error.message);
    throw error;
  }

  // What the running game has reported, for the calls that never return.
  let fn: string | null = null;
  let moves: number[] = [];
  const sandbox = new Sandbox(script, { timeoutMs }, (note) => {
    if (note.startsWith("f")) fn = note.slice(1);
    else moves.push(Number(note.slice(1)));
  });

  let meta: Meta;
  try {
    meta = await sandbox.meta();
  } catch (error) {
    if (!(error instanceof SandboxError)) throw error;
    return failure(aborted(error, "load"), error.message);
  }
  if (!validMeta(meta)) {
    return failure("meta", `meta needs id, title, description and players from 1 to ${MAX_PLAYERS}`, { fn: "meta" });
  }

  // Every player count gets its first game early, so failures show up soon.
  for (let seed = 1; seed <= games; seed++) {
    for (let players = meta.players.min; players <= meta.players.max; players++) {
      // The sandbox runs on this thread; let the server answer between games.
      await new Promise((resolve) => setImmediate(resolve));
      if (Date.now() > deadline) return failure("timeout", `the checks took over ${totalMs} ms`, { players, seed });
      fn = null;
      moves = [];
      try {
        const found = await sandbox.check(players, seed, maxDecisions);
        if (found) {
          return failure(found.gate, found.message, { players, seed, moves: found.moves, fn: found.fn });
        }
      } catch (error) {
        if (!(error instanceof SandboxError)) throw error;
        return failure(aborted(error, "error"), error.message, { players, seed, moves, fn });
      }
    }
  }
  return { ok: true, script, meta };
}
