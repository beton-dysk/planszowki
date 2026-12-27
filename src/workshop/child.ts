// Runs the skill's checker over one engine, in a process of its own (see check.ts).
//
// The engine is code a model wrote. It and the checker are evaluated together inside a
// new V8 context that holds no host object at all: no `process`, no `fetch`, no module
// loader, no code generation from strings. Only a string comes back out.
import { readFileSync } from "node:fs";
import { createContext, Script } from "node:vm";

const { program } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { program: string };
const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
const result: unknown = new Script(program).runInContext(context);
void Promise.resolve(result).then((text) => process.stdout.write(typeof text === "string" ? text : ""));
