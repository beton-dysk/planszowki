// Build step: makes every src/games/<id>/<name>.csv importable as "./<name>.csv.js",
// a module that exports the text. Node and the sandbox bundler both read that module.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

// Runs from dist/scripts.
const source = new URL("../../src/games/", import.meta.url);
const output = new URL("../src/games/", import.meta.url);

for (const entry of await readdir(source, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const game = new URL(`${entry.name}/`, source);
  for (const file of (await readdir(game)).filter((name) => name.endsWith(".csv"))) {
    await mkdir(new URL(`${entry.name}/`, output), { recursive: true });
    const text = await readFile(new URL(file, game), "utf8");
    await writeFile(new URL(`${entry.name}/${file}.js`, output), `export default ${JSON.stringify(text)};\n`);
  }
}
