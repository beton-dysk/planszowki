// The workshop with a fake model and a stand-in checker: card, correction, build with
// repairs, and a game that does not pass.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakeProvider } from "../src/llm/provider.js";
import { buildProgram, type CheckReport } from "../src/workshop/check.js";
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
  const workshop = new Workshop({ dataDir: dir, check: async () => report(scores.shift() ?? 0), save: () => {} });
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
