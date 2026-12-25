// The gates that run a game or the compiler, each in a fresh worker thread. A game can keep its
// thread busy for seconds, and the server has to keep answering.
import { Worker } from "node:worker_threads";
import type { GateRunners } from "../generate/generate.js";
import { TYPES_TIMEOUT_MS, TypeCheckTimeout } from "./types.js";

export type GateTask = { [K in keyof GateRunners]: { gate: K; args: Parameters<GateRunners[K]> } }[keyof GateRunners];

/** Past the compiler's own deadline, for a thread that is stuck and cannot act on it. */
const GRACE_MS = 10_000;

function inWorker<T>(task: GateTask, timeoutMs?: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: task });
    if (timeoutMs !== undefined) {
      const timer = setTimeout(() => {
        reject(new TypeCheckTimeout(`the type check took over ${timeoutMs} ms`));
        void worker.terminate();
      }, timeoutMs + GRACE_MS);
      worker.once("exit", () => clearTimeout(timer));
    }
    worker.once("message", resolve);
    worker.once("error", reject);
    // Has no effect after a report or an error.
    worker.once("exit", (code) => reject(new Error(`the ${task.gate} worker ended with code ${code} and no report`)));
  });
}

export const workerRunners: GateRunners = {
  runGates: (...args) => inWorker({ gate: "runGates", args }),
  runScenarios: (...args) => inWorker({ gate: "runScenarios", args }),
  runBot: (...args) => inWorker({ gate: "runBot", args }),
  checkTypes: (...args) => inWorker({ gate: "checkTypes", args }, args[1]?.timeoutMs ?? TYPES_TIMEOUT_MS),
  locate: (...args) => inWorker({ gate: "locate", args }, args[2]?.timeoutMs ?? TYPES_TIMEOUT_MS),
};
