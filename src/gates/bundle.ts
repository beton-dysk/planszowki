// Turns the untrusted source of a generated game into a script for the sandbox.
//
// The source is only ever transpiled (`bundle: false`): esbuild then reads no
// file at all. It must never be bundled. A bundling build expands
// `require("./" + x)` into every matching file on disk, and plugins cannot stop it.
import { fileURLToPath } from "node:url";
import { build, type BuildFailure, type Message } from "esbuild";

/** The only module a generated game may import, spelled as in `src/games/`. */
export const CORE_TYPES = "../../core/types.js";
export const MAX_SOURCE_BYTES = 64 * 1024;
export const MAX_SCRIPT_BYTES = 256 * 1024;

const srcRoot = fileURLToPath(new URL("../", import.meta.url));

export class BundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BundleError";
  }
}

const at = ({ text, location }: Message): string => (location ? `line ${location.line}: ${text}` : text);

async function transpile(source: string): Promise<string> {
  const result = await build({
    stdin: { contents: source, loader: "ts", sourcefile: "game.ts" },
    bundle: false,
    write: false,
    metafile: true,
    format: "cjs",
    platform: "neutral",
    target: "es2023",
    logLevel: "silent",
    // Keeps unused imports, so that they are reported too. It also stops the search for a tsconfig.json.
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    logOverride: { "unsupported-require-call": "warning", "unsupported-dynamic-import": "warning" },
  }).catch((error: BuildFailure) => {
    throw new BundleError(error.errors?.[0] ? at(error.errors[0]) : error.message);
  });

  const computed = result.warnings.find((w) => w.id === "unsupported-require-call" || w.id === "unsupported-dynamic-import");
  if (computed) throw new BundleError(`import is not allowed: ${at(computed)}`);
  const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
  const forbidden = imports.find((i) => i.path !== CORE_TYPES || i.kind === "dynamic-import");
  if (forbidden) throw new BundleError(`import of "${forbidden.path.slice(0, 100)}" is not allowed`);
  return result.outputFiles[0]!.text;
}

/**
 * Globals that the trusted code names. It gets its own bindings of them before the
 * untrusted module runs, which may redefine the globals (see `lockdown`).
 */
const CAPTURED = "globalThis, undefined, NaN, Infinity, Array, Error, JSON, Map, Math, Number, Object, Reflect, Set, String, Symbol";

let runtime: Promise<string> | undefined;

/** The trusted part of the script: the core, the checks and the sandbox operations. */
function bundleRuntime(): Promise<string> {
  runtime ??= build({
    stdin: {
      contents: `import { lab } from "./gates/harness.js"; globalThis.__lab = lab;`,
      resolveDir: srcRoot,
      sourcefile: "lab-entry.js",
    },
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2023",
    write: false,
    logLevel: "silent",
  }).then(
    (result) => `(function (${CAPTURED}) {\n${result.outputFiles[0]!.text}})(${CAPTURED});`,
    (error: unknown) => {
      // Do not keep a failure: the next call tries again.
      runtime = undefined;
      throw error;
    },
  );
  return runtime;
}

/**
 * Returns a script for `Sandbox`, with the same operations as `bundleGame` gives
 * plus `check` and `botStep`. With `test`, the source of a scenario test, it also has
 * `scenario`. Only evaluate it inside the sandbox, never in Node.
 */
export async function bundleSource(source: string, test?: string): Promise<string> {
  const modules = [await moduleOf(source)];
  if (test !== undefined) modules.push(await moduleOf(test));
  // The value of the last statement is the function that `Sandbox` calls.
  return `${await bundleRuntime()}
__lab(${modules.join(", ")});
`;
}

/** An untrusted source as a function that runs it and returns its exports. */
async function moduleOf(source: string): Promise<string> {
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) throw new BundleError(`source is over ${MAX_SOURCE_BYTES} bytes`);
  const code = await transpile(source);
  if (Buffer.byteLength(code) > MAX_SCRIPT_BYTES) throw new BundleError(`compiled source is over ${MAX_SCRIPT_BYTES} bytes`);
  // `require` only ever serves the types module, which is empty at run time.
  return `function () {
"use strict";
var module = { exports: {} }, exports = module.exports;
var require = function (path) {
  if (path !== ${JSON.stringify(CORE_TYPES)}) throw new Error("import is not allowed");
  return {};
};
${code}
return module.exports;
}`;
}
