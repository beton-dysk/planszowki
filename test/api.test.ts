import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createApp } from "../src/server.js";
import { Tables, type SeatView } from "../src/tables.js";

let now = 0;
const server = createApp(undefined, new Tables());
const small = createApp(undefined, new Tables({ maxTables: 1, idleMs: 1000, now: () => now }));
const listen = (s: Server) => new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));

before(async () => {
  await listen(server);
  await listen(small);
});
after(() => {
  server.close();
  small.close();
});

async function call(path: string, { token = "", body = undefined as unknown, app = server } = {}) {
  const { port } = app.address() as AddressInfo;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}

async function seats(game: string, bots: boolean[], app = server): Promise<string[]> {
  const reply = await call("/api/tables", { body: { game, bots }, app });
  assert.equal(reply.status, 201, reply.text);
  return reply.json.seats.map((s: { token: string }) => s.token);
}

const seat = async (token: string): Promise<SeatView> => (await call("/api/seat", { token })).json;

test("games are listed with Polish titles", async () => {
  const reply = await call("/api/games");
  const trade = reply.json.find((g: { id: string }) => g.id === "trade");
  assert.equal(trade.title, "Targowisko");
  assert.deepEqual(trade.players, { min: 2, max: 4 });
});

for (const game of ["trade", "draft", "gems", "coop"]) {
  test(`a full game of ${game} against bots`, async () => {
    const [token] = await seats(game, [false, true]);
    let data = await seat(token!);
    for (let moves = 0; !data.result; moves++) {
      assert.ok(moves < 2000, "the game did not end");
      assert.equal(data.toMove, 0, "bots play their own turns");
      const index = Math.floor(Math.random() * data.options.length);
      const reply = await call("/api/seat/move", { token: token!, body: { version: data.version, index } });
      assert.equal(reply.status, 200, reply.text);
      data = reply.json;
    }
    assert.equal(data.toMove, null);
    assert.deepEqual(data.options, []);
    assert.equal((await call(`/api/seat?since=${data.version}`, { token: token! })).status, 204);
  });
}

test("a seat never receives another seat's hidden data", async () => {
  const [first, second] = (await seats("draft", [false, false])) as [string, string];
  const hand = async (token: string) => ((await seat(token)).view as { hand: number[] }).hand;
  const hands = [await hand(first), await hand(second)];

  const mine = await call("/api/seat", { token: first });
  assert.ok(!mine.text.includes(second), "the other secret");
  assert.ok(!mine.text.includes(hands[1]!.join(",")), "the other hand");
  assert.ok(!/"(rng|deck|stack|picks)"/.test(mine.text), "raw state");
  assert.deepEqual((mine.json.view as { seen: unknown[] }).seen, []);

  // Seat 1 decides first: seat 2 gets no options and cannot move.
  const waiting = await seat(second);
  assert.equal(waiting.toMove, 0);
  assert.deepEqual(waiting.options, []);
  assert.equal((await call("/api/seat/move", { token: second, body: { version: 0, index: 0 } })).status, 409);

  // The pick stays secret after it is made.
  await call("/api/seat/move", { token: first, body: { version: 0, index: 0 } });
  const after = await seat(second);
  assert.equal((after.view as { pick: number | null }).pick, null);
  assert.ok(after.options.every((option) => hands[1]!.includes((option as { card: number }).card)));
  assert.ok(!JSON.stringify(after).includes(hands[0]!.join(",")));
});

test("a seat never receives another seat's hidden data through events", async () => {
  const [first, second] = (await seats("draft", [false, false])) as [string, string];
  const card = (await seat(first)).options[0] as { card: number };
  const reply = await call("/api/seat/move", { token: first, body: { version: 0, index: 0 } });
  const pick = { type: "move", seat: 0, from: "hand:0", to: "pick:0" };
  assert.deepEqual(reply.json.events, [{ version: 1, events: [{ ...pick, card: card.card }] }]);

  const theirs = (await call("/api/seat?since=0", { token: second })).json;
  assert.deepEqual(theirs.events, [{ version: 1, events: [pick] }]);
  assert.deepEqual((await seat(second)).events, [], "no events without `since`");

  // The second pick reveals both cards; the hands then move on and only the receiver sees them.
  const done = (await call("/api/seat/move", { token: second, body: { version: 1, index: 0 } })).json;
  const [last] = done.events;
  assert.equal(last.version, 2);
  const passed = last.events.filter((e: { to: string }) => e.to.startsWith("hand:"));
  assert.deepEqual(passed.map((e: object) => "cards" in e), [false, true]);
});

test("bad requests are rejected", async () => {
  const [token] = await seats("trade", [false, false]);
  const create = async (body: unknown) => (await call("/api/tables", { body })).status;
  assert.equal(await create({ game: "../core", bots: [false, false] }), 400);
  assert.equal(await create({ game: "trade", bots: [false] }), 400);
  assert.equal(await create({ game: "trade", bots: [true, true] }), 400);
  assert.equal(await create("{"), 400);
  assert.equal(await create({ game: "trade", bots: [false, false], pad: "x".repeat(2000) }), 413);
  const move = async (body: unknown) => (await call("/api/seat/move", { token: token!, body })).status;
  assert.equal(await move({ version: 0, index: -1 }), 400);
  assert.equal(await move({ version: 0, index: 1000 }), 400);
  assert.equal(await move({ version: 7, index: 0 }), 409);
  assert.equal((await call("/api/seat", { token: "wrong" })).status, 404);
  assert.equal((await call("/api/nothing")).status, 404);
});

test("tables are capped and expire when idle", async () => {
  const [token] = await seats("trade", [false, true], small);
  const full = await call("/api/tables", { body: { game: "trade", bots: [false, true] }, app: small });
  assert.equal(full.status, 503);
  now += 1001;
  assert.equal((await call("/api/seat", { token: token!, app: small })).status, 404);
  await seats("trade", [false, true], small);
});
