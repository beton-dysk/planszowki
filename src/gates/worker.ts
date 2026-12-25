// Entry of a gate worker thread: runs one gate and posts its report.
import { parentPort, workerData } from "node:worker_threads";
import { stop } from "esbuild";
import { runBot } from "./bot.js";
import type { GateTask } from "./in-worker.js";
import { runGates } from "./run.js";
import { runScenarios } from "./scenarios.js";

const task = workerData as GateTask;
const report =
  task.gate === "runGates"
    ? await runGates(...task.args)
    : task.gate === "runScenarios"
      ? await runScenarios(...task.args)
      : await runBot(...task.args);
// Ends the esbuild child process, so that the thread can end too.
await stop();
parentPort!.postMessage(report);
