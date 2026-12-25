// Turns the core plus one game into a plain script that QuickJS can evaluate.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const srcRoot = fileURLToPath(new URL("../", import.meta.url));

/**
 * The script defines `globalThis.__call(op, argsJson)`, which returns JSON.
 * It works on the compiled modules, so run it from the build output.
 */
export async function bundleGame(id: string): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`bad game id: ${id}`);
  const result = await build({
    stdin: {
      contents: `
        import { apply, create, pending } from "./core/core.js";
        import { rules } from "./games/${id}/rules.js";
        const ops = {
          meta: () => rules.meta,
          create: (players, seed) => create(rules, players, seed),
          pending: (state) => pending(rules, state),
          apply: (state, index) => apply(rules, state, index),
          view: (state, seat) => rules.view(state, seat),
        };
        globalThis.__call = (op, args) => JSON.stringify(ops[op](...JSON.parse(args)));
      `,
      resolveDir: srcRoot,
      sourcefile: "sandbox-entry.js",
    },
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2023",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}
