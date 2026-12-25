import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { DesignApi, type ProviderFactory } from "../src/design-api.js";
import type { GameCard } from "../src/elicit/card.js";
import { GenerateApi } from "../src/generate-api.js";
import { fakeProvider } from "../src/llm/provider.js";
import { createApp } from "../src/server.js";
import { DesignStore, GameStore, type GeneratedGame } from "../src/store.js";

const PASSWORD = "sekret-123";
const UNKNOWN = "00000000-0000-0000-0000-000000000000";
const root = mkdtempSync(join(tmpdir(), "games-"));
after(() => rmSync(root, { recursive: true, force: true }));
const dataDir = (): string => mkdtempSync(join(root, "d-"));

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const example = read("src/games/example/rules.ts");
const card = JSON.parse(read("test/fixtures/gems-card.json")) as GameCard;
card.scenarios = [{ ...card.scenarios[0]!, id: "deal" }];
const scenarioTest = `
  import type { ScenarioTest } from "../../core/types.js";
  export const scenario: ScenarioTest = (t) => {
    t.assert(t.view(t.start(2), 0).hand.length === 3, "everybody gets 3 cards");
  };
`;
const REPLIES = [JSON.stringify({ source: example }), JSON.stringify({ tests: [{ id: "deal", source: scenarioTest }] })];
const SETTINGS = { gates: { games: 2 }, bot: { games: 2, playouts: 2 } };

/** Saves a design whose interview is over. */
function finishedDesign(dir: string, id = UNKNOWN): string {
  const at = new Date().toISOString();
  new DesignStore(dir).save({
    id,
    createdAt: at,
    updatedAt: at,
    provider: "fake",
    description: "Gra.",
    step: { kind: "done", card },
    tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 },
    error: null,
  });
  return id;
}

async function start(t: TestContext, dir = dataDir(), provider?: ProviderFactory) {
  const replies = [...REPLIES];
  const fake: ProviderFactory = provider ?? ((log) => fakeProvider(() => replies.shift()!, log));
  const designs = new DesignApi({ password: PASSWORD, dataDir: dir, providers: { fake } });
  const server = createApp(undefined, undefined, designs, new GenerateApi(designs, SETTINGS));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown, token: string | null = PASSWORD) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const finished = async (id: string): Promise<any> => {
    for (let i = 0; i < 1200; i++) {
      const { body } = await call("GET", `/api/generated/${id}`);
      if (body.status !== "generating") return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("the generation did not end");
  };
  return { call, finished, dir };
}

test("every generation endpoint rejects a missing or wrong password", async (t) => {
  const routes: [string, string][] = [
    ["GET", "/api/generated"],
    ["POST", "/api/generated"],
    ["GET", `/api/generated/${UNKNOWN}`],
    ["DELETE", `/api/generated/${UNKNOWN}`],
    ["POST", `/api/generated/${UNKNOWN}/publish`],
    ["POST", `/api/generated/${UNKNOWN}/presentation`],
    ["GET", "/api/generated/unknown/route/here"],
  ];
  for (const [method, path] of routes) {
    // A fresh app each time, so that the rate limit does not answer instead.
    const { call } = await start(t);
    assert.equal((await call(method, path, undefined, null)).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, undefined, "zle")).status, 401, `${method} ${path}`);
  }
});

test("generate, publish and play a game to the end", async (t) => {
  t.mock.method(console, "error", () => {});
  const { call, finished, dir } = await start(t);
  const design = finishedDesign(dir);
  const builtIn = (await call("GET", "/api/games")).body.length;

  const started = await call("POST", "/api/generated", { design });
  assert.equal(started.status, 202);
  assert.equal(started.body.status, "generating");
  const { id } = started.body;
  assert.equal((await call("POST", "/api/generated", { design })).status, 409, "one at a time");
  assert.equal((await call("DELETE", `/api/generated/${id}`)).status, 409);

  const game = await finished(id);
  assert.equal(game.status, "passed", game.reason);
  assert.equal(game.source, example);
  assert.equal(game.tests[0].id, "deal");
  assert.equal(game.report.bot.games, 2);
  // The last two calls ask for a presentation; there is no reply left for them.
  assert.equal(game.tokens.calls, 3);
  assert.ok(game.progress.some((p: any) => p.stage === "bot" && p.status === "ok"));
  assert.equal((await call("GET", "/api/games")).body.length, builtIn, "not listed before publishing");

  assert.equal((await call("POST", `/api/generated/${id}/publish`)).status, 200);
  const lobby = (await call("GET", "/api/games")).body;
  assert.equal(lobby.length, builtIn + 1);
  assert.equal(lobby.at(-1).id, `g-${id}`);

  const table = await call("POST", "/api/tables", { game: `g-${id}`, bots: [false, true] });
  assert.equal(table.status, 201);
  const token = table.body.seats[0].token as string;
  let seat = (await call("GET", "/api/seat", undefined, token)).body;
  for (let moves = 0; !seat.result; moves++) {
    assert.ok(moves < 100, "the game ends");
    seat = (await call("POST", "/api/seat/move", { version: seat.version, index: 0 }, token)).body;
  }
  assert.ok(Array.isArray(seat.result.winners));

  assert.equal((await call("GET", "/api/generated")).body.games[0].published, true);
  assert.equal((await call("DELETE", `/api/generated/${id}`)).status, 200);
  assert.equal((await call("GET", "/api/games")).body.length, builtIn);
});

test("a published game uses its presentation, and it can be made anew", async (t) => {
  t.mock.method(console, "error", () => {});
  const layout = (title: string) =>
    JSON.stringify({ symbols: {}, cards: {}, zones: [{ type: "value", key: "hand", title }] });
  const replies = [...REPLIES, layout("Ręka"), layout("Karty"), "{}", "{}"];
  const { call, finished, dir } = await start(t, dataDir(), (log) => fakeProvider(() => replies.shift()!, log));
  const { id } = (await call("POST", "/api/generated", { design: finishedDesign(dir) })).body;
  const game = await finished(id);
  assert.equal(game.presentation.game, `g-${id}`);
  assert.equal(game.presentationError, null);

  const file = `/present/g-${id}.json`;
  assert.equal((await call("GET", file, undefined, null)).status, 404, "not before publishing");
  await call("POST", `/api/generated/${id}/publish`);
  assert.deepEqual((await call("GET", file, undefined, null)).body, game.presentation);

  const restyle = async () => {
    const started = await call("POST", `/api/generated/${id}/presentation`, {});
    assert.equal(started.status, 202);
    assert.equal(started.body.presenting, true);
    for (let i = 0; i < 1200; i++) {
      const { body } = await call("GET", `/api/generated/${id}`);
      if (!body.presenting) return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("the presentation did not end");
  };
  const changed = await restyle();
  assert.equal(changed.presentation.zones[0].title, "Karty");
  assert.equal(changed.published, true);
  assert.equal(changed.tokens.calls, 4);

  const failed = await restyle();
  assert.match(failed.presentationError, /wyglądu/);
  assert.equal(failed.presentation.zones[0].title, "Karty", "the old one stays");
  assert.equal(failed.tokens.calls, 6);
});

test("only a finished design can be generated", async (t) => {
  const { call } = await start(t);
  assert.equal((await call("POST", "/api/generated", { design: UNKNOWN })).status, 404);
  assert.equal((await call("POST", "/api/generated", {})).status, 400);
  const created = (await call("POST", "/api/designs", {})).body;
  assert.equal((await call("POST", "/api/generated", { design: created.id })).status, 409);
});

test("a failed generation is reported and cannot be published", async (t) => {
  t.mock.method(console, "error", () => {});
  const { call, finished, dir } = await start(t, dataDir(), (log) => fakeProvider([], log));
  const { id } = (await call("POST", "/api/generated", { design: finishedDesign(dir) })).body;
  const game = await finished(id);
  assert.equal(game.status, "failed");
  assert.match(game.reason, /Wywołanie modelu/);
  assert.equal((await call("POST", `/api/generated/${id}/publish`)).status, 409);
});

test("broken stored games do not take the server down", async (t) => {
  t.mock.method(console, "error", () => {});
  const dir = dataDir();
  const store = new GameStore(dir);
  const meta = { id: "broken", title: "Zepsuta", description: "", players: { min: 2, max: 2 } };
  const record = (n: number, changes: Partial<GeneratedGame>): string => {
    const id = `00000000-0000-0000-0000-00000000000${n}`;
    const at = new Date().toISOString();
    store.save({
      id,
      designId: UNKNOWN,
      title: "Zepsuta",
      provider: "fake",
      createdAt: at,
      updatedAt: at,
      status: "passed",
      published: true,
      progress: [],
      tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 },
      reason: null,
      source: "export const rules = {",
      tests: null,
      meta,
      report: null,
      ...changes,
    });
    return id;
  };
  const syntax = record(1, {});
  const loops = record(2, { source: "for (;;) {}\nexport const rules = {};" });
  record(3, { meta: null });
  const interrupted = record(4, { status: "generating", published: false });

  const { call } = await start(t, dir);
  const lobby = await call("GET", "/api/games");
  assert.equal(lobby.status, 200);
  const ids = lobby.body.map((g: any) => g.id).filter((id: string) => id.startsWith("g-"));
  assert.deepEqual(ids.sort(), [`g-${syntax}`, `g-${loops}`]);
  for (const id of ids) {
    assert.equal((await call("POST", "/api/tables", { game: id, bots: [false, true] })).status, 500, id);
  }
  assert.equal((await call("POST", "/api/tables", { game: "example", bots: [false, true] })).status, 201);
  assert.equal((await call("GET", `/api/generated/${interrupted}`)).body.status, "failed");
});
