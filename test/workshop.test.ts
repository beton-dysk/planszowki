// The workshop with a fake model and a stand-in checker: card, correction, build with
// repairs, and a game that does not pass.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakeProvider } from "../src/llm/provider.js";
import { buildProgram, skillChecker, type CheckReport } from "../src/workshop/check.js";
import { skillPainter } from "../src/workshop/graphics.js";
import { MAX_REPAIRS, Workshop, type Job } from "../src/workshop/workshop.js";

const CARD = "# Noc\n\n## Strony\n\n## Zasady\n\n### `krok` Krok (x)\n\n## Liczby\n\n## Koniec i punkty\n";
const SOURCE = "export default () => ({});";

const report = (wynik: number): CheckReport => ({
  umowa: [],
  niezgodnosci: [],
  martwe: [],
  przyklady: [{ id: "a", zasada: "krok", waga: "blokuje", wynik, bledy: wynik === 1 ? [] : [{ kat: "skutek", ok: false, tresc: "źle" }], W: [{ kat: "skutek", ok: wynik === 1, tresc: "" }] }],
});

function setup(t: { after(fn: () => void): void }, scores: number[]) {
  const dir = mkdtempSync(join(tmpdir(), "workshop-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ["SKILL.md", "references/strony.md", "references/umowa.md", ...["karta.md", "gra.mjs", "przyklady.json"].map((f) => `assets/gry/targ/${f}`)]) {
    mkdirSync(join(dir, "skill", file, ".."), { recursive: true });
    writeFileSync(join(dir, "skill", file), "x");
  }
  const workshop = new Workshop({ dataDir: dir, check: async () => report(scores.shift() ?? 0), paint: async () => ({ samples: [], problems: [] }), save: () => {} });
  const job: Job = { id: "1", createdAt: "", updatedAt: "", brief: null, description: "gra", game: "w-1", card: null, phase: "new", log: [], result: null, error: null, tokens: { calls: 0, inputTokens: 0, outputTokens: 0 } };
  const provider = fakeProvider((system) => {
    if (system.startsWith("Jesteś projektantem")) return JSON.stringify({ card: CARD });
    if (system.startsWith("Piszesz `przyklady.json`")) return JSON.stringify({ examples: [{ id: "a", zasada: "krok" }] });
    return JSON.stringify({ source: SOURCE });
  }, () => {});
  return { dir, workshop, job, provider };
}

test("card, a correction kept as a lesson, and a build that needs two repairs", async (t) => {
  const { dir, workshop, job, provider } = setup(t, [0, 0, 1]);
  await workshop.writeCard(job, provider);
  assert.equal(job.phase, "card");
  await workshop.writeCard(job, provider, "Mniej rund.");
  assert.match(readFileSync(join(dir, "gry", "w-1", "PRZYKLADY-ZASAD.md"), "utf8"), /Mniej rund\./);
  await workshop.build(job, provider);
  assert.equal(job.result?.passed, true);
  assert.equal(job.result?.repairs, 2);
  assert.ok(existsSync(join(dir, "gry", "w-1", "gra.mjs")));
});

test("a game that never passes is kept, with what is wrong", async (t) => {
  const { dir, workshop, job, provider } = setup(t, []);
  await workshop.writeCard(job, provider);
  await workshop.build(job, provider);
  assert.equal(job.result?.passed, false);
  assert.equal(job.result?.repairs, MAX_REPAIRS);
  assert.match(job.result!.problems[0]!, /krok \/ a: źle/);
  assert.equal(JSON.parse(readFileSync(join(dir, "gry", "w-1", "wynik.json"), "utf8")).passed, false);
});

test("an engine that imports something is not even run", () => {
  assert.throws(() => buildProgram("", "", { engine: "import fs from 'node:fs';\nexport default 1", card: "", examples: [] }));
});

test("a screen block of the wrong shape counts as a mistake", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "screen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(
    join(dir, "scripts", "wspolne.mjs"),
    "export const losZ = () => ({ jeden: (a) => a[0] });\nexport const nowa = (g) => g.start();\nexport const otworz = (m) => m;\n",
  );
  writeFileSync(join(dir, "scripts", "sprawdz.mjs"), "export async function glowna() { return { umowa: [], niezgodnosci: [], przyklady: [], martwe: [] }; }\n");
  const engine = (siatka: string) => `export default {
    gracze: [2, 2], start: () => ({ strona: ["a", "b"] }), koniec: () => [1, 0], pokaz: () => [{ siatka: ${siatka} }] };
  `;
  const check = skillChecker(dir);
  // A finished game is never drawn, so this one stays open for a step.
  const open = (s: string) => engine(s).replace("koniec: () => [1, 0]", "koniec: (s) => s.n ? [1, 0] : null, kto: () => [0], ruchy: () => [{}], zrob: (s) => { s.n = 1; }");
  const bad = await check({ engine: open("[['x']]"), card: "", examples: [] });
  assert.match(bad.umowa[0]!.tresc, /siatka/);
  const good = await check({ engine: open("{ kol: 1, pola: [{ n: 0, znaki: [] }] }"), card: "", examples: [] });
  assert.deepEqual(good.umowa, []);
});

test("a drawing has to let the player tell apart moves aimed at the same thing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "paint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(
    join(dir, "scripts", "wspolne.mjs"),
    "export const losZ = () => ({ jeden: (a) => a[0] });\nexport const nowa = (g) => g.start();\nexport const otworz = (m) => m;\nexport const kopia = (x) => JSON.parse(JSON.stringify(x));\n",
  );
  // Two ways into the same ruins: give up the oar or the coin.
  const engine = `export default {
    gracze: [2, 2], start: () => ({ strona: ["sam", "sam"], n: 0 }), koniec: (s) => (s.n > 20 ? [1, 0] : null), kto: () => [0],
    widzi: (s) => s, ruchy: () => [{ oddaj: "wiosło" }, { oddaj: "moneta" }], zrob: (s, m) => { s.n++; s.ostatnio = m[0].oddaj; } };`;
  const drawing = (cards: string) => `export default () => ({ draw(k) { k.click({}, k.moves); ${cards} } });`;
  const paint = skillPainter(dir);
  const blind = await paint({ engine, widok: drawing("") });
  assert.match(blind.problems.join(" "), /nic nie rozróżnia/);
  const telling = await paint({ engine, widok: drawing("if (k.narrowing) for (const m of k.moves) k.click({}, [m]);") });
  assert.deepEqual(telling.problems, []);
});

