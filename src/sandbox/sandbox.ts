// Runs a bundled game inside QuickJS (WebAssembly) with hard limits.
// The state stays on the host as JSON and goes in with every call, so a broken
// runtime can be thrown away at any time without losing a game.
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  RELEASE_SYNC,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
} from "quickjs-emscripten";
import type { Pending } from "../core/core.js";
import type { Meta, Seat, State } from "../core/types.js";
import type { BotStep, SandboxFailure, ScenarioFailure } from "../gates/harness.js";

const PAGE = 64 * 1024;
const MIB = 1024 * 1024;
/** The WASM module starts with 16 MiB and can never grow past 64 MiB. */
const INITIAL_PAGES = (16 * MIB) / PAGE;
const MAXIMUM_PAGES = (64 * MIB) / PAGE;

export interface Limits {
  /** Deadline of one call, including loading the script into a new runtime. */
  timeoutMs: number;
  /** QuickJS allocator limit. A soft one: the WASM maximum holds without it. */
  memoryBytes: number;
  stackBytes: number;
}

const DEFAULT_LIMITS: Limits = { timeoutMs: 2000, memoryBytes: 48 * MIB, stackBytes: 512 * 1024 };

export class SandboxError extends Error {
  /** Size of the WASM memory when the call failed. */
  readonly wasmBytes: number;

  constructor(message: string, wasmBytes: number) {
    super(message);
    this.name = "SandboxError";
    this.wasmBytes = wasmBytes;
  }
}

interface Live {
  memory: WebAssembly.Memory;
  runtime: QuickJSRuntime;
  context: QuickJSContext;
  /** The value of the script, when it is a function; otherwise `__call` is looked up. */
  entry?: QuickJSHandle;
}

export class Sandbox {
  readonly #script: string;
  readonly #limits: Limits;
  readonly #onNote: ((note: string) => void) | undefined;
  #live: Live | undefined;

  /**
   * `script` comes from `bundleGame` or `bundleSource`. With `onNote` the script finds a
   * `__note(text)` function; the gates use it to learn where an aborted call was.
   */
  constructor(script: string, limits: Partial<Limits> = {}, onNote?: (note: string) => void) {
    this.#script = script;
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
    this.#onNote = onNote;
  }

  meta(): Promise<Meta> {
    return this.#call("meta", []);
  }

  create<D = unknown>(players: number, seed: number): Promise<State<D>> {
    return this.#call("create", [players, seed]);
  }

  pending<M = unknown>(state: State): Promise<Pending<M> | null> {
    return this.#call("pending", [state]);
  }

  /** Returns the new state; the given one is not changed. */
  apply<D = unknown>(state: State<D>, index: number): Promise<State<D>> {
    return this.#call("apply", [state, index]);
  }

  view<V = unknown>(state: State, seat: Seat): Promise<V> {
    return this.#call("view", [state, seat]);
  }

  /** Plays and checks one random game; only for scripts from `bundleSource`. */
  check(players: number, seed: number, maxDecisions: number): Promise<SandboxFailure | null> {
    return this.#call("check", [players, seed, maxDecisions]);
  }

  /** Runs the scenario test; only for scripts from `bundleSource` with a test. */
  scenario(): Promise<ScenarioFailure | null> {
    return this.#call("scenario", []);
  }

  /** Plays one decision of a bot game; only for scripts from `bundleSource`. */
  botStep(state: State, botSeat: Seat, seed: number, playouts: number): Promise<BotStep> {
    return this.#call("botStep", [state, botSeat, seed, playouts]);
  }

  async #call<T>(op: string, args: unknown[]): Promise<T> {
    const json = JSON.stringify(args);
    if (!this.#live) {
      const fresh = await this.#boot();
      this.#live ??= fresh;
    }
    // Everything below is synchronous, so no other call can interleave.
    const live = this.#live;
    const output = this.#guard(live, () => {
      const { context } = live;
      using fn = live.entry?.dup() ?? context.getProp(context.global, "__call");
      using opHandle = context.newString(op);
      using argsHandle = context.newString(json);
      using result = context.unwrapResult(context.callFunction(fn, context.undefined, opHandle, argsHandle));
      if (context.typeof(result) !== "string") throw new Error(`${op} returned no JSON`);
      return context.getString(result);
    });
    return JSON.parse(output) as T;
  }

  /** A new WASM module with its own memory, with the script loaded. */
  async #boot(): Promise<Live> {
    const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: MAXIMUM_PAGES });
    const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory: memory }));
    const runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(this.#limits.memoryBytes);
    runtime.setMaxStackSize(this.#limits.stackBytes);
    const live: Live = { memory, runtime, context: runtime.newContext() };
    const onNote = this.#onNote;
    if (onNote) {
      const { context } = live;
      // A block body: a value returned here would reach the guest as an error.
      using note = context.newFunction("__note", (text) => {
        onNote(context.getString(text).slice(0, 80));
      });
      context.setProp(context.global, "__note", note);
    }
    this.#guard(live, () => {
      const value = live.context.unwrapResult(live.context.evalCode(this.#script));
      if (live.context.typeof(value) === "function") live.entry = value;
      else value.dispose();
    });
    return live;
  }

  /**
   * Runs `work` under the deadline. After any failure the runtime may be out of
   * memory or half unwound, so it is dropped without being disposed (which could
   * abort) and the garbage collector takes its WASM memory.
   */
  #guard<T>(live: Live, work: () => T): T {
    live.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + this.#limits.timeoutMs));
    try {
      return work();
    } catch (error) {
      if (this.#live === live) this.#live = undefined;
      const message = error instanceof Error ? error.message : String(error);
      throw new SandboxError(message, live.memory.buffer.byteLength);
    }
  }
}
