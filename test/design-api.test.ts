import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import {
  DesignApi,
  FAILURE_WINDOW_MS,
  MAX_DESCRIPTION,
  MAX_DESIGNS,
  MAX_FAILURES,
  MAX_FAILURES_PER_CLIENT,
  type DesignOptions,
  type ProviderFactory,
} from "../src/design-api.js";
import type { GameCard } from "../src/elicit/card.js";
import { fakeProvider } from "../src/llm/provider.js";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

const PASSWORD = "sekret-123";
const root = mkdtempSync(join(tmpdir(), "designs-"));
after(() => rmSync(root, { recursive: true, force: true }));
const dataDir = (): string => mkdtempSync(join(root, "d-"));

const gems = JSON.parse(readFileSync(new URL("../../test/fixtures/gems-card.json", import.meta.url), "utf8")) as GameCard;

/** A provider that answers from a shared list of replies. */
function scripted(...replies: unknown[]): ProviderFactory {
  return (log) =>
    fakeProvider(() => {
      const reply = replies.shift();
      assert.notEqual(reply, undefined, "unexpected model call");
      return typeof reply === "string" ? reply : JSON.stringify(reply);
    }, log);
}

interface Options {
  password?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Starts an app; the returned function calls it. */
async function start(t: TestContext, options: DesignOptions = {}) {
  const designs = new DesignApi({ password: PASSWORD, dataDir: dataDir(), providers: { fake: scripted() }, ...options });
  const server: Server = createApp(undefined, new Tables(), designs);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = (): Promise<unknown> => new Promise((resolve) => server.close(resolve));
  t.after(close);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, { password = PASSWORD, body, headers }: Options = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(password === null ? {} : { authorization: `Bearer ${password}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  /** The design once its model step has ended. */
  const settled = async (id: string): Promise<any> => {
    for (let i = 0; i < 200; i++) {
      const { body } = await call("GET", `/api/designs/${id}`);
      if (!body.busy) return body;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("the step did not end");
  };
  return { call, settled, close };
}

const ROUTES: [string, string][] = [
  ["GET", "/api/designs"],
  ["GET", "/api/designs/providers"],
  ["POST", "/api/designs"],
  ["GET", "/api/designs/00000000-0000-0000-0000-000000000000"],
  ["DELETE", "/api/designs/00000000-0000-0000-0000-000000000000"],
  ["POST", "/api/designs/00000000-0000-0000-0000-000000000000/provider"],
  ["POST", "/api/designs/00000000-0000-0000-0000-000000000000/description"],
  ["POST", "/api/designs/00000000-0000-0000-0000-000000000000/answers"],
  ["POST", "/api/designs/00000000-0000-0000-0000-000000000000/scenarios"],
  ["GET", "/api/designs/unknown/route/here"],
];

test("every design endpoint rejects a missing or wrong password", async (t) => {
  for (const [method, path] of ROUTES) {
    // A fresh app each time, so that the rate limit does not answer instead.
    const { call } = await start(t);
    assert.equal((await call(method, path, { password: null })).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, { password: "zle" })).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, { password: `${PASSWORD}x` })).status, 401, `${method} ${path}`);
  }
});

test("without a password everything is refused, tables stay public", async (t) => {
  const { call } = await start(t, { password: "" });
  for (const [method, path] of ROUTES) {
    assert.equal((await call(method, path, { password: "anything" })).status, 503, `${method} ${path}`);
    assert.equal((await call(method, path, { password: null })).status, 503, `${method} ${path}`);
  }
  assert.equal((await call("GET", "/api/games", { password: null })).status, 200);
});

test("wrong passwords lock a client out for a while", async (t) => {
  let time = 1_000_000;
  const { call } = await start(t, { now: () => time });
  const from = (ip: string, password = PASSWORD) =>
    call("GET", "/api/designs", { password, headers: { "cf-connecting-ip": ip } });
  for (let i = 0; i < MAX_FAILURES_PER_CLIENT; i++) assert.equal((await from("1.1.1.1", "zle")).status, 401);
  assert.equal((await from("1.1.1.1")).status, 429, "even the right password waits");
  assert.equal((await from("2.2.2.2")).status, 200);
  time += FAILURE_WINDOW_MS + 1;
  assert.equal((await from("1.1.1.1")).status, 200);

  // Changing the claimed address does not get past the total limit.
  for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await from(`10.0.0.${i}`, "zle")).status, 401);
  assert.equal((await from("10.0.1.1", "zle")).status, 429);
});

test("interview from description to confirmed scenarios, surviving a restart", async (t) => {
  const { end, ...drafted } = gems.fields;
  const scenario = (id: string) => ({ id, name: "n", given: "g", when: "w", then: "t" });
  const dir = dataDir();
  const replies = scripted(
    { fields: drafted },
    { questions: [{ field: "end", text: "Kiedy koniec?", options: ["a", "b"], default: "a" }] },
    { fields: { end: { value: "Do 15 punktów.", source: "user" } }, questions: [] },
    { scenarios: [scenario("one"), scenario("two"), scenario("three")] },
  );
  const first = await start(t, { dataDir: dir, providers: { fake: replies } });
  const created = await first.call("POST", "/api/designs", { body: {} });
  assert.equal(created.status, 201);
  const id = created.body.id as string;

  const sent = await first.call("POST", `/api/designs/${id}/description`, { body: { description: "Gra o witrażach." } });
  assert.equal(sent.status, 202);
  const asked = await first.settled(id);
  assert.equal(asked.step.kind, "questions");
  assert.equal(asked.tokens.calls, 2);
  assert.ok(asked.tokens.inputTokens > 0 && asked.tokens.outputTokens > 0);
  await first.close();

  const second = await start(t, { dataDir: dir, providers: { fake: replies } });
  assert.deepEqual((await second.call("GET", `/api/designs/${id}`)).body, asked, "the design survives a restart");
  assert.equal((await second.call("POST", `/api/designs/${id}/answers`, { body: { answers: [] } })).status, 400);
  assert.equal((await second.call("POST", `/api/designs/${id}/answers`, { body: { answers: [""] } })).status, 202);
  const proposed = await second.settled(id);
  assert.equal(proposed.step.kind, "scenarios");
  assert.equal(proposed.step.card.fields.end.value, "Do 15 punktów.");

  const verdicts = proposed.step.scenarios.map((s: { id: string }) => ({ id: s.id }));
  const twice = { verdicts: [verdicts[0], verdicts[0]] };
  assert.equal((await second.call("POST", `/api/designs/${id}/scenarios`, { body: twice })).status, 400);
  assert.equal((await second.call("POST", `/api/designs/${id}/scenarios`, { body: { verdicts } })).status, 202);
  const done = await second.settled(id);
  assert.equal(done.step.kind, "done");
  assert.equal(done.tokens.calls, 4);

  const list = await second.call("GET", "/api/designs");
  assert.equal(list.body.designs.length, 1);
  assert.equal(list.body.designs[0].title, done.step.card.fields.title.value);
  assert.equal((await second.call("DELETE", `/api/designs/${id}`)).status, 200);
  assert.equal((await second.call("GET", `/api/designs/${id}`)).status, 404);
});

test("a failed model step is reported, counted and can be sent again", async (t) => {
  t.mock.method(console, "error", () => {});
  const { call, settled } = await start(t, { providers: { fake: scripted("nie JSON", "nadal nie") } });
  const { id } = (await call("POST", "/api/designs", { body: {} })).body;
  await call("POST", `/api/designs/${id}/description`, { body: { description: "Gra." } });
  const failed = await settled(id);
  assert.equal(failed.step, null);
  assert.match(failed.error, /formacie/);
  assert.equal(failed.tokens.calls, 2);
  assert.equal(failed.description, "Gra.");
});

test("a design takes one model step at a time", async (t) => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow: ProviderFactory = () => ({
    name: "slow",
    model: "slow",
    available: true,
    async complete() {
      await gate;
      throw new Error("stopped");
    },
  });
  t.mock.method(console, "error", () => {});
  const { call, settled } = await start(t, { providers: { slow } });
  const { id } = (await call("POST", "/api/designs", { body: {} })).body;
  const body = { description: "Gra." };
  assert.equal((await call("POST", `/api/designs/${id}/description`, { body })).body.busy, true);
  assert.equal((await call("POST", `/api/designs/${id}/description`, { body })).status, 409);
  assert.equal((await call("DELETE", `/api/designs/${id}`)).status, 409);
  release();
  assert.ok((await settled(id)).error);
});

test("providers can be listed and chosen", async (t) => {
  const missing: ProviderFactory = () => ({ ...fakeProvider([]), available: false });
  const { call } = await start(t, { providers: { missing, fake: scripted() } });
  const listed = (await call("GET", "/api/designs/providers")).body.providers;
  assert.deepEqual(listed.map((p: any) => [p.name, p.available]), [["missing", false], ["fake", true]]);
  const created = (await call("POST", "/api/designs", { body: {} })).body;
  assert.equal(created.provider, "fake", "the first available one is the default");
  for (const provider of ["missing", "nope", "toString", 1]) {
    assert.equal((await call("POST", "/api/designs", { body: { provider } })).status, 400, String(provider));
    assert.equal((await call("POST", `/api/designs/${created.id}/provider`, { body: { provider } })).status, 400);
  }
  assert.equal((await call("POST", `/api/designs/${created.id}/provider`, { body: { provider: "fake" } })).status, 200);
});

test("request sizes and the number of designs are limited", async (t) => {
  const { call } = await start(t);
  const { id } = (await call("POST", "/api/designs", { body: {} })).body;
  const describe = (description: string) => call("POST", `/api/designs/${id}/description`, { body: { description } });
  assert.equal((await describe("a".repeat(MAX_DESCRIPTION + 1))).status, 400);
  assert.equal((await describe("a".repeat(100_000))).status, 413);
  for (let i = 1; i < MAX_DESIGNS; i++) assert.equal((await call("POST", "/api/designs", { body: {} })).status, 201);
  assert.equal((await call("POST", "/api/designs", { body: {} })).status, 409);
  assert.equal((await call("GET", "/api/designs/..%2f..%2fpackage")).status, 404);
});
