// `sprawdz.mjs` of the skill, run over an engine that was just written. The server never
// evaluates the engine itself: a child process does, with no environment (so no keys),
// read access to one temporary directory, and the context described in child.ts.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const CHILD = fileURLToPath(new URL("./child.js", import.meta.url));
export const CHECK_TIMEOUT_MS = 6 * 60_000;

export interface Mistake {
  kat: string;
  ok: boolean;
  tresc: string;
}

export interface ExampleResult {
  id: string;
  zasada: string;
  waga: string;
  wynik: number;
  bledy: Mistake[];
  W: Mistake[];
}

/** The report of sprawdz.mjs. */
export interface CheckReport {
  umowa: { co: string; ile: number; tresc: string }[];
  niezgodnosci: string[];
  przyklady: ExampleResult[];
  martwe: string[];
}

export interface CheckInput {
  engine: string;
  card: string;
  examples: unknown[];
}

const strip = (code: string): string => code.replace(/^import .*$/gm, "").replace(/^export (default )?/gm, "");

/** One script: the skill's shared code, its checker and the engine under test. */
export function buildProgram(shared: string, checker: string, { engine, card, examples }: CheckInput): string {
  if (/\bimport\b\s*[({'"*\w]/.test(engine)) throw new Error("silnik nie może niczego importować");
  if (!/^export default /m.test(engine)) throw new Error("silnik musi zaczynać się od `export default`");
  // The last block of the checker is its command line.
  const library = strip(checker.split("\nif (process.argv[1]")[0]!).replace(
    /^async function wczytaj\(.*$/m,
    "",
  );
  const module_ = engine.replace(/^export default /m, "const __engine = ");
  const data = JSON.stringify({ card, examples }).replace(/</g, "\\u003c");
  return [
    "(async () => {",
    '"use strict";',
    strip(shared),
    library,
    `const __data = ${data};`,
    "const __game = (() => {",
    module_,
    ";return otworz(__engine); })();",
    "async function wczytaj() { return { gra: __game, przyklady: __data.examples, karta: __data.card }; }",
    'return JSON.stringify(await glowna("."));',
    "})()",
  ].join("\n");
}

export type Checker = (input: CheckInput) => Promise<CheckReport>;

/** Throws an Error with a Polish-readable message when the engine cannot be checked at all. */
export function skillChecker(skillDir: string, timeoutMs = CHECK_TIMEOUT_MS): Checker {
  return async (input) => {
    const scripts = join(skillDir, "scripts");
    const [shared, checker] = await Promise.all([
      readFile(join(scripts, "wspolne.mjs"), "utf8"),
      readFile(join(scripts, "sprawdz.mjs"), "utf8"),
    ]);
    const program = buildProgram(shared, checker, input);
    const dir = await mkdtemp(join(tmpdir(), "check-"));
    try {
      const file = join(dir, "job.json");
      await writeFile(file, JSON.stringify({ program }));
      const args = [
        "--permission",
        `--allow-fs-read=${CHILD}`,
        `--allow-fs-read=${file}`,
        "--disallow-code-generation-from-strings",
        "--max-old-space-size=256",
        CHILD,
        file,
      ];
      const { stdout } = await run(process.execPath, args, { env: {}, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
      if (!stdout) throw new Error("sprawdzanie nie zwróciło wyniku");
      return JSON.parse(stdout) as CheckReport;
    } catch (error) {
      const failed = error as { killed?: boolean; stderr?: string; message: string };
      if (failed.killed) throw new Error("silnik się zawiesza: sprawdzanie nie skończyło się w wyznaczonym czasie");
      // The first lines of a stack trace name the syntax or load error.
      const detail = failed.stderr?.split("\n").find((line) => /Error/.test(line));
      throw new Error(detail ?? failed.message.slice(0, 300));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
