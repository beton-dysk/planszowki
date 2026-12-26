// The gates take one self-contained source that imports only the contract. A built-in
// game with card data is turned into one by putting the parser and the CSV texts in it.
import { readdirSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");

export function gameSource(id: string): string {
  let source = read(`games/${id}/rules.ts`);
  if (!readdirSync(new URL(`../../src/games/${id}/`, import.meta.url)).some((f) => f.endsWith(".csv"))) return source;
  source = source.replace(/^import .* from "\.\.\/\.\.\/core\/csv\.js";\n/m, () => read("core/csv.ts").replace(/^export /gm, ""));
  return source.replace(
    /^import (\w+) from "\.\/(.+\.csv)\.js";$/gm,
    (_, name: string, file: string) => `const ${name} = ${JSON.stringify(read(`games/${id}/${file}`))};`,
  );
}
