import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { GameCard } from "../src/elicit/card.js";
import { MAX_QUESTIONS, nextStep, reviewScenarios, startInterview } from "../src/elicit/interview.js";
import type { Question, Step } from "../src/elicit/interview.js";
import { fakeProvider, LlmError } from "../src/llm/provider.js";

const gems = (): GameCard =>
  JSON.parse(readFileSync(new URL("../../test/fixtures/gems-card.json", import.meta.url), "utf8")) as GameCard;

/** A fake model that records what it was sent. */
function scripted(...replies: unknown[]) {
  const inputs: any[] = [];
  const systems: string[] = [];
  const provider = fakeProvider(
    (system, input) => {
      systems.push(system);
      inputs.push(JSON.parse(input));
      const reply = replies.shift();
      assert.notEqual(reply, undefined, "unexpected model call");
      return typeof reply === "string" ? reply : JSON.stringify(reply);
    },
    () => {},
  );
  return { provider, inputs, systems };
}

const question = (field: string): Question => ({
  field: field as Question["field"],
  text: `Pytanie o ${field}?`,
  options: ["a", "b"],
  default: "a",
});

const scenario = (id: string) => ({ id, name: "n", given: "g", when: "w", then: "t" });

function expectKind<K extends Step["kind"]>(step: Step, kind: K): Extract<Step, { kind: K }> {
  assert.equal(step.kind, kind);
  return step as Extract<Step, { kind: K }>;
}

test("draft, question round, answers and scenario confirmation", async () => {
  const { fields } = gems();
  const { end, tieBreak, ...drafted } = fields;
  const model = scripted(
    { fields: drafted },
    { questions: [question("tieBreak"), question("title"), question("end")] },
    { fields: { end: { value: "Do 15 punktów.", source: "user" }, tieBreak: { value: "a", source: "assumed" } }, questions: [] },
    { scenarios: [scenario("one"), scenario("two"), scenario("three")] },
    { scenarios: [{ ...scenario("three"), then: "inaczej" }] },
  );

  const asked = expectKind(await startInterview(model.provider, "Gra o witrażach."), "questions");
  assert.deepEqual(model.inputs[0], { description: "Gra o witrażach." });
  assert.deepEqual(asked.questions.map((q) => q.field), ["end", "tieBreak"], "only gaps, in checklist order");
  assert.deepEqual(model.inputs[1].answers, []);
  assert.deepEqual(model.inputs[1].gaps.map((g: { field: string }) => g.field), ["end", "tieBreak"]);

  const proposed = expectKind(
    await nextStep(model.provider, asked.card, [
      { question: asked.questions[0]!, answer: "Do 15 punktów." },
      { question: asked.questions[1]!, answer: " " },
    ]),
    "scenarios",
  );
  assert.deepEqual(model.inputs[2].answers, [
    { field: "end", question: "Pytanie o end?", answer: "Do 15 punktów." },
    { field: "tieBreak", question: "Pytanie o tieBreak?", answer: "a", byDefault: true },
  ]);
  assert.equal(proposed.card.fields.end.source, "user");
  assert.equal(proposed.card.fields.tieBreak.source, "assumed");
  assert.deepEqual(proposed.scenarios.map((s) => [s.id, s.source, s.confirmed]), [
    ["one", "suggested", false],
    ["two", "suggested", false],
    ["three", "suggested", false],
  ]);

  const corrected = expectKind(
    await reviewScenarios(model.provider, proposed.card, [{ id: "one" }, { id: "two" }, { id: "three", correction: "Nie tak." }]),
    "scenarios",
  );
  assert.deepEqual(model.inputs[4].corrections, [{ id: "three", correction: "Nie tak." }]);
  assert.deepEqual(corrected.scenarios, [{ ...scenario("three"), then: "inaczej", source: "user", confirmed: false }]);

  const done = expectKind(await reviewScenarios(model.provider, corrected.card, [{ id: "three" }]), "done");
  assert.ok(done.card.scenarios.every((s) => s.confirmed && s.source === "user"));
  assert.equal(model.inputs.length, 5, "a plain confirmation needs no model call");
  assert.ok(model.systems.every((s) => s.length > 100), "prompts come from files");
});

test("a round never has more than 5 questions", async () => {
  const names = ["title", "summary", "players", "components", "setup", "turn", "actions", "end"];
  const model = scripted({ fields: {} }, { questions: names.map(question) });
  const step = expectKind(await startInterview(model.provider, "Gra."), "questions");
  assert.equal(step.questions.length, MAX_QUESTIONS);
  assert.deepEqual(step.questions.map((q) => q.field), ["summary", "players", "components", "setup", "turn"]);
});

test("an empty list does not block a later accepted default", async () => {
  const model = scripted(
    { fields: { components: { value: [], source: "user" } } },
    { questions: [question("components")] },
    { fields: { components: { value: [{ name: "karty" }], source: "assumed" } }, questions: [question("summary")] },
  );
  const asked = expectKind(await startInterview(model.provider, "Gra."), "questions");
  assert.equal(asked.card.fields.components.source, "empty");
  const next = expectKind(
    await nextStep(model.provider, asked.card, [{ question: asked.questions[0]!, answer: "" }]),
    "questions",
  );
  assert.deepEqual(next.card.fields.components.value, [{ name: "karty" }]);
});

test("an invalid reply is retried once", async () => {
  const bad = { questions: [{ ...question("end"), default: "c" }] };
  const card = gems();
  card.fields.end = { value: null, source: "empty" };

  const fixed = scripted("not json", { questions: [question("end")] });
  expectKind(await nextStep(fixed.provider, card), "questions");
  assert.match(fixed.inputs[1].previousReplyRejected, /not the expected JSON/);

  const broken = scripted(bad, { questions: [] });
  await assert.rejects(nextStep(broken.provider, card), (e) => e instanceof LlmError && e.kind === "bad_reply");
  assert.equal(broken.inputs.length, 2);
});

test("new scenarios may not reuse ids, and an unknown verdict is an error", async () => {
  const card = gems();
  card.scenarios.length = 2;
  const model = scripted({ scenarios: [scenario("take-two")] }, { scenarios: [scenario("fresh")] });
  const step = expectKind(await nextStep(model.provider, card), "scenarios");
  assert.deepEqual(step.scenarios.map((s) => s.id), ["fresh"]);
  await assert.rejects(reviewScenarios(model.provider, card, [{ id: "nope" }]), /unknown scenario/);
});
