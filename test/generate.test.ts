import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { GameCard } from "../src/elicit/card.js";
import { generateGame, type Progress } from "../src/generate/generate.js";
import { locate, splice } from "../src/generate/snippets.js";
import { runGates } from "../src/gates/run.js";
import { checkTypes } from "../src/gates/types.js";
import { fakeProvider } from "../src/llm/provider.js";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const example = read("src/games/example/rules.ts");
const card = JSON.parse(read("test/fixtures/gems-card.json")) as GameCard;
card.scenarios = [{ ...card.scenarios[0]!, id: "deal", name: "Po trzy karty" }];

const scenarioTest = (cards: number) => `
  import type { ScenarioTest } from "../../core/types.js";
  export const scenario: ScenarioTest = (t) => {
    t.assert(t.view(t.start(2), 0).hand.length === ${cards}, "everybody gets ${cards} cards");
  };
`;
const rules = (source: string) => JSON.stringify({ source });
const tests = (cards = 3) => JSON.stringify({ tests: [{ id: "deal", source: scenarioTest(cards) }] });

/** A view that shows the deck: a type-correct fault that the random games find. */
const leaking = example.replace("deckSize: deck.length,", "deckSize: deck.length, next: deck[0],");
const options = { gates: { games: 2 }, bot: { games: 2, playouts: 2 } };

/** A fake model that records what it was sent. */
function scripted(...replies: string[]) {
  const calls: { system: string; input: any }[] = [];
  const provider = fakeProvider(
    (system, input) => {
      calls.push({ system, input: JSON.parse(input) });
      const reply = replies.shift();
      assert.notEqual(reply, undefined, "unexpected model call");
      return reply!;
    },
    () => {},
  );
  return { provider, calls };
}

test("success on the first try", async () => {
  const model = scripted(rules(example), tests());
  const progress: Progress[] = [];
  const result = await generateGame(model.provider, card, { ...options, onProgress: (p) => progress.push(p) });
  assert.ok(result.ok, JSON.stringify(!result.ok && result.failure));
  assert.equal(result.meta.id, "example");
  assert.deepEqual([result.attempts, result.repairs, result.rewrites, result.calls], [1, 0, 0, 2]);
  assert.ok(result.usage.inputTokens > 0 && result.usage.outputTokens > 0);
  assert.deepEqual(
    progress.filter((p) => p.status === "ok").map((p) => p.stage),
    ["write", "types", "games", "tests", "scenarios", "bot"],
  );
  assert.match(model.calls[0]!.system, /export interface Rules</, "the contract is in the prompt");
});

test("success after a repair that only sees the offending function", async () => {
  const { snippet } = await locate(example, ["view"]);
  const model = scripted(rules(leaking), JSON.stringify({ code: `${snippet!.code},` }), tests());
  const result = await generateGame(model.provider, card, options);
  assert.ok(result.ok, JSON.stringify(!result.ok && result.failure));
  assert.equal(result.source, example);
  assert.deepEqual([result.attempts, result.repairs, result.rewrites], [2, 1, 0]);

  const { input } = model.calls[1]!;
  assert.equal(input.violated.gate, "hidden-info");
  assert.match(input.code, /^view\(/);
  assert.doesNotMatch(input.code, /determinize/);
  assert.equal(input.test, undefined);
});

test("a failing scenario repair gets the test and may correct it", async () => {
  const model = scripted(rules(example), tests(4), JSON.stringify({ test: scenarioTest(3) }));
  const result = await generateGame(model.provider, card, options);
  assert.ok(result.ok, JSON.stringify(!result.ok && result.failure));
  const { input } = model.calls[2]!;
  assert.equal(input.scenario.id, "deal");
  assert.match(input.test, /length === 4/);
  assert.match(input.code, /^frames:/);
});

test("gives up after the limit: repairs, one rewrite, a Polish reason", async () => {
  const { snippet } = await locate(leaking, ["view"]);
  const same = JSON.stringify({ code: snippet!.code });
  // The second repair reply is malformed: it still counts against the limit.
  const model = scripted(rules(leaking), same, "not JSON", rules(leaking));
  const result = await generateGame(model.provider, card, { ...options, maxRepairs: 2 });
  assert.ok(!result.ok);
  assert.deepEqual([result.repairs, result.rewrites, result.calls], [2, 1, 4]);
  assert.match(result.reason, /Nie udało się utworzyć gry/);
  assert.equal(result.failure?.gate, "hidden-info");
  assert.equal(model.calls[3]!.input.previousAttemptFailed.gate, "hidden-info");
});

test("a type check over the time limit ends with a readable reason", async () => {
  const model = scripted(rules(example));
  const result = await generateGame(model.provider, card, { ...options, types: { timeoutMs: 1 } });
  assert.ok(!result.ok);
  assert.match(result.reason, /sprawdzanie typów kodu nie skończyło się na czas/);
  assert.equal(result.source, example);
});

test("a failed model call ends with a readable reason", async () => {
  const provider = fakeProvider([], () => {});
  const result = await generateGame(provider, card, options);
  assert.ok(!result.ok);
  assert.match(result.reason, /Wywołanie modelu/);
});

test("a type error is located by its line", async () => {
  const wrong = example.replace("const best = s.data.table", "const best: string = s.data.table");
  const [first] = await checkTypes(wrong);
  const line = Number(/line (\d+):/.exec(first!)![1]);
  const { snippet, types } = await locate(wrong, [line]);
  assert.match(snippet!.code, /^run\(/);
  assert.ok(types.some((t) => t.startsWith("interface Data")));
  assert.equal(splice(wrong, snippet!, snippet!.code), wrong);
});

test("a function named by the rules object is found behind comments and blank lines", async () => {
  const source = `const other = 1;

// What a seat sees.
function view() {
  return other;
}

export const rules = { view };
`;
  const { snippet } = await locate(source, ["view"]);
  assert.match(snippet!.code, /^function view\(\)/);
});

test("a test that does not compile is repaired without touching the rules", async () => {
  const unbuildable = JSON.stringify({ tests: [{ id: "deal", source: `import fs from "node:fs";` }] });
  const model = scripted(rules(example), unbuildable, JSON.stringify({ test: scenarioTest(3) }));
  const result = await generateGame(model.provider, card, options);
  assert.ok(result.ok, JSON.stringify(!result.ok && result.failure));
  assert.equal(model.calls[2]!.input.code, undefined);
});

test("the example in the prompt passes the gates", async () => {
  const blocks = [...read("prompts/generate.md").matchAll(/```ts\n([\s\S]*?)\n```/g)];
  const source = blocks.at(-1)![1]!;
  assert.deepEqual(await checkTypes(source), []);
  const report = await runGates(source, { games: 2 });
  assert.ok(report.ok, JSON.stringify(!report.ok && report.failure));
});
