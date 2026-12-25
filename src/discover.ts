// Node side of the game list: every directory in games/ is a game. No registry to edit.
import { readdir } from "node:fs/promises";
import type { Rules } from "./core/types.js";

export async function discoverGames(root = new URL("./games/", import.meta.url)): Promise<Rules[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const ids = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  return Promise.all(
    ids.map(async (id) => {
      const module = (await import(new URL(`${id}/rules.js`, root).href)) as { rules?: Rules };
      if (module.rules?.meta.id !== id) throw new Error(`games/${id}/rules.ts must export rules with meta.id "${id}"`);
      return module.rules;
    }),
  );
}
