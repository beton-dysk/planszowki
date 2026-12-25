// Entry of a gate worker thread: runs one gate and posts its report.
import { parentPort, workerData } from "node:worker_threads";
import { stop } from "esbuild";
import { locate } from "../generate/snippets.js";
import { runBot } from "./bot.js";
import type { GateTask } from "./in-worker.js";
import { runGates } from "./run.js";
import { runScenarios } from "./scenarios.js";
import { checkTypes } from "./types.js";

const task = workerData as GateTask;
const run = () => {
  switch (task.gate) {
    case "runGates":
      return runGates(...task.args);
    case "runScenarios":
      return runScenarios(...task.args);
    case "runBot":
      return runBot(...task.args);
    case "checkTypes":
      return checkTypes(...task.args);
    case "locate":
      return locate(...task.args);
  }
};
// A thrown error, like a type check deadline, reaches the parent as the worker's "error".
const report = await run();
// Ends the esbuild child process, so that the thread can end too.
await stop();
parentPort!.postMessage(report);
