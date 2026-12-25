import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { emptyCard, FIELD_NAMES, mergeAnswers, validateAnswers, validateCard } from "../src/elicit/card.js";
import type { GameCard, Scenario, Source } from "../src/elicit/card.js";
import { findGaps, loadChecklist } from "../src/elicit/checklist.js";

const fixture = (): GameCard =>
  JSON.parse(readFileSync(new URL("../../test/fixtures/gems-card.json", import.meta.url), "utf8")) as GameCard;

const scenario = (source: Scenario["source"], confirmed: boolean, then: string): Scenario => ({
  id: "s",
  name: "n",
  given: "g",
  when: "w",
  then,
  confirmed,
  source,
});

test("the checklist finds gaps in an empty card, in the order of the rules", () => {
  const gaps = findGaps(emptyCard());
  assert.deepEqual(
    gaps.map((g) => g.id),
    loadChecklist().map((r) => r.id),
  );
  assert.ok(gaps.every((g) => g.hint));
  assert.deepEqual(
    new Set(gaps.map((g) => g.field)),
    new Set([...FIELD_NAMES, "scenarios"]),
    "every field has a rule",
  );
});

test("the gems fixture is a valid card without gaps", () => {
  assert.deepEqual(validateCard(fixture()), []);
  assert.deepEqual(findGaps(fixture()), []);
});

test("an empty list is a gap for actions but an answer for hidden information", () => {
  const card = fixture();
  card.fields.actions.value = [];
  card.fields.hidden.value = [];
  assert.deepEqual(
    findGaps(card).map((g) => g.id),
    ["actions"],
  );
});

test("unconfirmed scenarios leave a gap", () => {
  const card = fixture();
  for (const s of card.scenarios) s.confirmed = false;
  assert.deepEqual(
    findGaps(card).map((g) => g.field),
    ["scenarios"],
  );
});

test("a user value is never overwritten by a suggested or assumed one", () => {
  const card = fixture();
  for (const source of ["suggested", "assumed", "empty"] satisfies Source[]) {
    const value = source === "empty" ? null : "inne";
    const merged = mergeAnswers(card, { fields: { end: { value, source } } });
    assert.deepEqual(merged.fields.end, card.fields.end, source);
  }
  const changed = mergeAnswers(card, { fields: { end: { value: "nowe", source: "user" } } });
  assert.deepEqual(changed.fields.end, { value: "nowe", source: "user" });
  assert.deepEqual(card, fixture(), "the input card is not modified");
});

test("weaker sources fill gaps and give way to stronger ones", () => {
  const end = (card: GameCard, value: string, source: Source) => mergeAnswers(card, { fields: { end: { value, source } } });
  const assumed = end(emptyCard(), "a", "assumed");
  assert.equal(assumed.fields.end.value, "a");
  const suggested = end(assumed, "b", "suggested");
  assert.equal(suggested.fields.end.value, "b");
  assert.equal(end(suggested, "c", "assumed").fields.end.value, "b");
});

test("user and confirmed scenarios are kept, and only the user confirms", () => {
  const start = mergeAnswers(emptyCard(), { scenarios: [scenario("suggested", true, "a")] });
  assert.equal(start.scenarios[0]!.confirmed, false);

  const confirmed = mergeAnswers(start, { scenarios: [scenario("user", true, "b")] });
  assert.deepEqual(confirmed.scenarios, [scenario("user", true, "b")]);
  for (const source of ["suggested", "assumed"] as const) {
    assert.deepEqual(mergeAnswers(confirmed, { scenarios: [scenario(source, false, "c")] }).scenarios, confirmed.scenarios);
  }

  const accepted: GameCard = { ...emptyCard(), scenarios: [scenario("suggested", true, "a")] };
  assert.deepEqual(mergeAnswers(accepted, { scenarios: [scenario("suggested", false, "c")] }).scenarios, accepted.scenarios);
});

test("validation reports malformed cards and answers", () => {
  const card = fixture() as unknown as { fields: Record<string, unknown>; scenarios: unknown[] };
  card.fields.players = { value: { min: 4, max: 2 }, source: "user" };
  card.fields.end = { value: "x", source: "empty" };
  card.fields.extra = { value: null, source: "empty" };
  card.scenarios.push(card.scenarios[0]);
  assert.deepEqual(validateCard(card), [
    "fields.extra: unknown field",
    "fields.players.value: min is greater than max",
    "fields.end.value: must be null when empty",
    "scenarios[4].id: duplicate id",
  ]);
  assert.deepEqual(validateAnswers({ fields: { title: { value: "T", source: "user" } } }), []);
  assert.deepEqual(validateAnswers({ fields: { actions: { value: [{ name: "a" }], source: "model" } } }), [
    "fields.actions.source: unknown source",
  ]);
  assert.ok(validateCard({}).length > 0);
  assert.ok(validateAnswers(null).length > 0);
});
