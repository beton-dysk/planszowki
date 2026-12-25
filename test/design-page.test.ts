// The design page: its files are served, and the API calls it makes, in its order,
// take a design from the password to a finished card with the fake provider.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DesignApi } from "../src/design-api.js";
import { FIELD_NAMES, type GameCard } from "../src/elicit/card.js";
import { fakeProvider } from "../src/llm/provider.js";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

const dataDir = mkdtempSync(join(tmpdir(), "design-page-"));
after(() => rmSync(dataDir, { recursive: true, force: true }));
const web = (file: string): string => readFileSync(new URL(`../../web/${file}`, import.meta.url), "utf8");
const gems = JSON.parse(readFileSync(new URL("../../test/fixtures/gems-card.json", import.meta.url), "utf8")) as GameCard;

test("the lobby links to the design page, which never inserts HTML", () => {
  assert.match(web("index.html"), /href="\/design\.html"/);
  assert.doesNotMatch(web("design.js"), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  for (const name of FIELD_NAMES) assert.match(web("design.js"), new RegExp(`\\b${name}: "`), `no label for ${name}`);
});

test("the page flow: password, description, questions, correction, confirmation", async (t) => {
  const { end, ...drafted } = gems.fields;
  const scenario = (id: string) => ({ id, name: "n", given: "g", when: "w", then: "t" });
  const replies = [
    { fields: drafted },
    { questions: [{ field: "end", text: "Kiedy koniec?", options: ["a", "b"], default: "a" }] },
    { fields: { end: { value: "Po 10 rundach.", source: "user" } }, questions: [] },
    { scenarios: [scenario("one"), scenario("two"), scenario("three")] },
    { fields: {}, scenarios: [scenario("two")] },
  ];
  const designs = new DesignApi({
    password: "haslo",
    dataDir,
    providers: { fake: (log) => fakeProvider(() => JSON.stringify(replies.shift()), log) },
  });
  const server = createApp(undefined, new Tables(), designs);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const [path, type] of [["/design.html", "text/html"], ["/design.js", "text/javascript"]]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get("content-type")?.startsWith(type!), path);
  }

  const api = async (path: string, body?: unknown): Promise<any> => {
    const response = await fetch(`${base}/api/designs${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer haslo", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.ok(response.ok, `${path}: ${response.status}`);
    return response.json();
  };
  /** Sends a step and reads the design until `busy` is false, as the page does. */
  const step = async (id: string, action: string, body: unknown): Promise<any> => {
    await api(`/${id}/${action}`, body);
    for (let i = 0; i < 200; i++) {
      const design = await api(`/${id}`);
      if (!design.busy) {
        assert.equal(design.error, null);
        return design;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("the step did not end");
  };

  assert.equal((await api("/providers")).providers[0].name, "fake");
  const { id } = await api("", { provider: "fake" });
  const asked = await step(id, "description", { description: "Gra o witrażach." });
  assert.equal(asked.step.kind, "questions");

  const proposed = await step(id, "answers", { answers: ["Po 10 rundach."] });
  assert.equal(proposed.step.kind, "scenarios");

  const corrected = await step(id, "scenarios", {
    verdicts: [{ id: "one" }, { id: "two", correction: "Nie tak." }, { id: "three" }],
  });
  assert.deepEqual(corrected.step.scenarios.map((s: { id: string }) => s.id), ["two"]);

  const done = await step(id, "scenarios", { verdicts: [{ id: "two" }] });
  assert.equal(done.step.kind, "done");
  assert.equal(done.tokens.calls, 5);
  assert.equal((await api("")).designs[0].kind, "done");
});
