// The gates that run a game, each in a fresh worker thread. A game can keep its
// thread busy for seconds, and the server has to keep answering.
import { Worker } from "node:worker_threads";
import type { GateRunners } from "../generate/generate.js";

export type GateTask = { [K in keyof GateRunners]: { gate: K; args: Parameters<GateRunners[K]> } }[keyof GateRunners];

function inWorker<T>(task: GateTask): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: task });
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
};
