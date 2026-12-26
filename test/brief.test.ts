// The order set with the sliders: parsing, the known games near it, and its way to the model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describeBrief, loadAtlas, parseBrief, similarGames } from "../src/elicit/brief.js";
import { validateCard } from "../src/elicit/card.js";
import { startInterview } from "../src/elicit/interview.js";
import { fakeProvider } from "../src/llm/provider.js";

test("an untouched form orders nothing", () => {
  assert.equal(parseBrief(undefined), null);
  assert.equal(parseBrief({ relation: "", length: "", world: "  ", features: { licytacja: 0 } }), null);
});

test("unknown or out-of-range values are rejected", () => {
  assert.throws(() => parseBrief({ features: { nope: 1 } }));
  assert.throws(() => parseBrief({ features: { licytacja: 2 } }));
  assert.throws(() => parseBrief({ relation: "nope" }));
  assert.throws(() => parseBrief({ world: "x".repeat(501) }));
});

test("the nearest known games come from the atlas file, and none without it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "atlas.json");
  const game = (name: string, features: Record<string, number>) => ({ name, decision: "d", features, arrows: [] });
  writeFileSync(file, JSON.stringify([game("Daleka", { licytacja: 1 }), game("Bliska", { zarzadzanie_reka: 0.8 })]));
  const brief = parseBrief({ features: { zarzadzanie_reka: 0.9 } })!;
  assert.equal(similarGames(brief, loadAtlas(file))[0]!.name, "Bliska");
  assert.deepEqual(similarGames(brief, loadAtlas(join(dir, "missing.json"))), []);
});

test("the order reaches the model and stays on the card", async () => {
  const inputs: string[] = [];
  const replies = [
    { fields: { title: { value: "Lód", source: "suggested" } } },
    { fields: {}, questions: [{ field: "summary", text: "O czym?", options: ["a", "b"], default: "a" }] },
  ];
  const provider = fakeProvider((_system, input) => {
    inputs.push(input);
    return JSON.stringify(replies.shift());
  });
  const brief = parseBrief({ relation: "rywalizacja", world: "Europa", features: { licytacja: 0.9 } })!;
  const step = await startInterview(provider, "", brief);
  assert.equal(step.card.brief?.world, "Europa");
  assert.deepEqual(validateCard(step.card), []);
  for (const input of inputs) assert.match(input, /"world":"Europa"/);
  assert.match(JSON.stringify(describeBrief(brief)), /"feature":"licytacja","weight":0\.9/);
});
