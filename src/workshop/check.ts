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

/**
 * The blocks `pokaz()` may return, checked by drawing a few games. The contract names the
 * blocks but not their shapes, and the table of the skill stops at the first wrong one.
 */
const SCREEN_CHECK = `
function __screen(g) {
  if (!g.pokaz) return null;
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const shape = {
    liczby: [isObj, "{nazwa: wartość}"],
    pasek: [(x) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === "number"), "[ile, z_ilu]"],
    karty: [Array.isArray, "[tekst, ...]"],
    lista: [Array.isArray, "[tekst, ...]"],
    siatka: [(x) => isObj(x) && typeof x.kol === "number" && Array.isArray(x.pola) && x.pola.every((p) => isObj(p) && Array.isArray(p.znaki) && p.znaki.every(Array.isArray)), "{kol: liczba_kolumn, pola: [{n, tlo, znaki: [[tekst, 0|1|2], ...]}, ...]}"],
    gracze: [(x) => Array.isArray(x) && x.length > 0 && x.every((r) => isObj(r) && typeof r.g === "number" && isObj(r.pola)), "[{g: numer_gracza, pola: {nazwa: wartość}}, ...]"],
  };
  try {
    for (let seed = 1; seed <= 3; seed++) {
      const los = losZ(seed), s = nowa(g, { gracze: g.gracze[seed === 1 ? 0 : 1] }, los);
      for (let step = 0; step < 60 && !g.koniec(s); step++) {
        if (step % 6 === 0) for (let p = 0; p < s.strona.length; p++) {
          const blocks = g.pokaz(s, p);
          if (!Array.isArray(blocks)) return "pokaz() ma zwrócić listę bloków";
          for (const b of blocks) for (const [key, [ok, want]] of Object.entries(shape)) {
            if (b[key] !== undefined && !ok(b[key])) return "blok \\"" + key + "\\" w pokaz() ma mieć kształt " + want;
          }
        }
        const moves = {};
        for (const p of g.kto(s)) moves[p] = los.jeden(g.ruchy(s, p));
        g.zrob(s, moves, los);
      }
    }
  } catch (e) { return "pokaz() rzuca błąd: " + e.message; }
  return null;
}`;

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
    SCREEN_CHECK,
    'const __report = await glowna(".");',
    "const __bad = __screen(__game);",
    'if (__bad) __report.umowa.push({ co: "ekran gry", ile: 1, tresc: __bad });',
    "return JSON.stringify(__report);",
    "})()",
  ].join("\n");
}

export type Checker = (input: CheckInput) => Promise<CheckReport>;

/** Runs a script in the isolated child and returns the string it resolves to. */
export async function runIsolated(program: string, timeoutMs = CHECK_TIMEOUT_MS): Promise<string> {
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
    return stdout;
  } catch (error) {
    const failed = error as { killed?: boolean; stderr?: string; message: string };
    if (failed.killed) throw new Error("silnik się zawiesza: sprawdzanie nie skończyło się w wyznaczonym czasie");
    // The first lines of a stack trace name the syntax or load error.
    const detail = failed.stderr?.split("\n").find((line) => /Error/.test(line));
    throw new Error(detail ?? failed.message.slice(0, 300));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The skill's shared code and an engine, without their imports and exports. */
export const engineSource = (shared: string, engine: string): string =>
  [strip(shared), "const __game = (() => {", engine.replace(/^export default /m, "const __engine = "), ";return otworz(__engine); })();"].join("\n");

/** Throws an Error with a Polish-readable message when the engine cannot be checked at all. */
export function skillChecker(skillDir: string, timeoutMs = CHECK_TIMEOUT_MS): Checker {
  return async (input) => {
    const scripts = join(skillDir, "scripts");
    const [shared, checker] = await Promise.all([
      readFile(join(scripts, "wspolne.mjs"), "utf8"),
      readFile(join(scripts, "sprawdz.mjs"), "utf8"),
    ]);
    const text = await runIsolated(buildProgram(shared, checker, input), timeoutMs);
    return JSON.parse(text) as CheckReport;
  };
}
