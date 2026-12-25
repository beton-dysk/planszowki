// Scenario gate: the confirmed scenarios of a game card as executable tests.
// A test is untrusted, model-written source like the rules; both run only inside
// the sandbox. Its form is `ScenarioTest` in src/core/types.ts.
import { Sandbox, SandboxError } from "../sandbox/sandbox.js";
import { BundleError, bundleSource } from "./bundle.js";
import { aborted, failure, type GateFailure } from "./run.js";

export interface ScenarioSource {
  /** The id of the card scenario. */
  id: string;
  /** A module that exports `scenario`. */
  source: string;
}

export type ScenarioReport = { ok: true; passed: number } | { ok: false; failure: GateFailure };

export interface ScenarioOptions {
  /** Deadline of loading and of each test. */
  timeoutMs?: number;
  /** Deadline of the whole run. */
  totalMs?: number;
}

/** Runs the tests against the rules source and reports the first failure. */
export async function runScenarios(
  rules: string,
  tests: readonly ScenarioSource[],
  { timeoutMs = 20_000, totalMs = 300_000 }: ScenarioOptions = {},
): Promise<ScenarioReport> {
  const deadline = Date.now() + totalMs;
  try {
    // So that a broken rules source is not blamed on a test.
    await bundleSource(rules);
  } catch (error) {
    if (error instanceof BundleError) return failure("bundle", error.message);
    throw error;
  }

  for (const [passed, { id, source }] of tests.entries()) {
    const fail = (gate: GateFailure["gate"], message: string, details: Partial<GateFailure> = {}) =>
      failure(gate, `scenario ${id}: ${message}`, details);
    // The sandbox runs on this thread; let the server answer between tests.
    await new Promise((resolve) => setImmediate(resolve));
    if (Date.now() > deadline) return fail("timeout", `the tests took over ${totalMs} ms after ${passed} of them`);

    let script: string;
    try {
      script = await bundleSource(rules, source);
    } catch (error) {
      if (error instanceof BundleError) return fail("bundle", error.message);
      throw error;
    }

    // What the running test has reported, for the calls that never return.
    let fn: string | null = null;
    let moves: number[] = [];
    let players: number | null = null;
    let seed: number | null = null;
    const sandbox = new Sandbox(script, { timeoutMs }, (note) => {
      if (note.startsWith("f")) fn = note.slice(1);
      else if (note.startsWith("m")) moves.push(Number(note.slice(1)));
      else {
        [players, seed] = note.slice(1).split(",").map(Number) as [number, number];
        moves = [];
      }
    });
    try {
      const found = await sandbox.scenario();
      if (found) {
        return fail(found.gate, found.message, {
          players: found.players,
          seed: found.seed,
          moves: found.moves,
          fn: found.fn,
        });
      }
    } catch (error) {
      if (!(error instanceof SandboxError)) throw error;
      return fail(aborted(error, "load"), error.message, { players, seed, moves, fn });
    }
  }
  return { ok: true, passed: tests.length };
}
