// The canvas table: what it shows and which moves its pieces make. The drawing itself needs a browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

const web = (file: string): string => readFileSync(new URL(`../../web/${file}`, import.meta.url), "utf8");
const gems = (): any => JSON.parse(web("present/gems.json"));
const model = await import(new URL("../../web/table/model.js", import.meta.url).href);
const log = await import(new URL("../../web/table/log.js", import.meta.url).href);

interface Move {
  type: string;
  card?: number;
  color?: string;
  colors?: string[];
}

async function opening(players = 2) {
  const tables = new Tables();
  const [seat] = await tables.create("gems", [false, ...Array(players - 1).fill(true)]);
  const data = (await tables.view(seat!.token))!;
  const table = model.buildTable(gems(), data.view, { seat: data.seat, bots: data.bots, options: data.options });
  return { data, table, options: data.options as Move[] };
}

test("every opening move of gems has a piece on the table, and nothing is left over", async () => {
  const { table, options } = await opening(4);
  assert.equal(table.reached.size, options.length);
  assert.deepEqual(table.rest, {});
  assert.deepEqual(table.rows.map((r: any) => r.cards[0].level), [3, 2, 1], "the hardest cards are on top");
  assert.deepEqual(table.accents, ["cinnabar", "lapis", "malachite", "ochre", "soot"], "gold is never bought");
  assert.equal(table.players.length, 4);
  assert.equal(table.sides[0].cards.length, 5, "patrons");
});

test("only cards that can be bought light up", async () => {
  const { table, options } = await opening();
  for (const card of table.rows.flatMap((r: any) => r.cards)) {
    assert.ok(card.moves.length > 0, "every card can be reserved");
    assert.equal(card.glow, card.moves.some((i: number) => options[i]!.type === "buy"));
  }
});

test("lifting tokens leads to the moves that take exactly them", async () => {
  const { table, options } = await opening();
  const { moves } = table.banks[0];
  const chosen = (ids: string[]) => model.exact(ids, moves).map((m: any) => options[m.index]);
  const lift = (...ids: string[]) => ids.reduce((selection, id) => model.toggle(selection, id, moves), [] as string[]);

  assert.deepEqual(chosen(lift("cinnabar", "lapis", "ochre"))[0].colors, ["cinnabar", "lapis", "ochre"]);
  assert.equal(model.missing(lift("cinnabar"), moves), 1, "a second of the same colour is one move");
  assert.equal(chosen(lift("lapis", "lapis"))[0].color, "lapis", "two of one colour");
  assert.deepEqual(lift("lapis", "lapis", "lapis"), [], "a third click puts them back");
  assert.deepEqual(lift("lapis", "ochre", "lapis"), ["ochre"], "no pair next to another colour");
  assert.deepEqual(lift("gold"), [], "gold cannot be taken");
});

test("buttons get the short name of a move", () => {
  assert.equal(model.verb({ label: "Kup z rezerwy: witraż poziomu 1" }), "Kup z rezerwy");
  assert.equal(model.verb({ label: "Zarezerwuj w ciemno z talii poziomu 1" }), "Zarezerwuj");
  assert.equal(model.verb({ label: "Pasuj" }), "Pasuj");
  assert.equal(model.verb({}), "Zatwierdź");
});

test("unexpected data lands in the list instead of breaking the table", () => {
  const view = { bank: 7, market: [1], extra: "x", players: [3] };
  const table = model.buildTable(gems(), view, { seat: 0, options: [] });
  assert.deepEqual(table.rest, { bank: 7, market: [1], extra: "x", "gracz 1": { value: 3 } });
  assert.deepEqual(model.buildTable(gems(), "nothing", { seat: 0 }).rest, "nothing");
});

test("zones without pieces are written out, and their moves stay buttons", () => {
  const style = {
    game: "x",
    symbols: { ore: { name: "ruda" } },
    cards: { plain: { id: "id" } },
    zones: [
      { type: "piles", key: "supply", title: "Zapas", click: { fields: ["good"] } },
      { type: "value", key: "round", title: "Runda" },
      { type: "players", key: "players", title: "Gracze", parts: [{ type: "rows", key: "built", title: "Budowle", card: "plain", rowTitle: "Rząd" }] },
    ],
  };
  const view = { supply: { ore: 2 }, round: 3, players: [{ built: [[{ id: 1 }]] }] };
  const table = model.buildTable(style, view, { seat: 0, options: [{ good: "ore" }] });
  assert.deepEqual(table.piles, [{ title: "Zapas", text: "ruda: 2" }]);
  assert.equal(table.values[0].value, 3);
  assert.equal(table.players[0].hands[0].cards.length, 1);
  assert.equal(table.reached.size, 0);
});

test("the server hands out the drawing library itself", async (t) => {
  const server = createApp();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reply = await fetch(`${base}/vendor/pixi.js`);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.match(await reply.text(), /export\{/);
  // The scripts of the table ask for it with the build version.
  assert.match(await (await fetch(`${base}/table/scene.js`)).text(), /\.\.\/vendor\/pixi\.js\?v=[\w-]+/);
});

const name = (seat: number) => `gracz ${seat + 1}`;
const pigments = /cynober|lazuryt|malachit|ochr|sadz|złot|cinnabar|lapis|soot|gold/i;

/** The log of one move by seat 2, on an opening table. */
async function logged(table: any, ...events: object[]) {
  const list = log.entries([{ version: 1, events: events.map((e) => ({ type: "move", seat: 1, ...e })) }], [table]);
  assert.equal(list.length, 1);
  const text: string = log.entryText(list[0], name);
  assert.doesNotMatch(text, pigments);
  return { text, parts: list[0].parts };
}

test("the log says that tokens were taken or given back", async () => {
  const { table } = await opening();
  const taken = await logged(table, { from: "bank", to: "tokens:1", token: "lapis", count: 2 });
  assert.equal(taken.text, "Gracz 2 bierze");
  assert.deepEqual(taken.parts[0].pieces, [{ kind: "token", id: "lapis", count: 2 }]);
  const discarded = await logged(table, { from: "tokens:1", to: "bank", token: "soot", count: 1 });
  assert.equal(discarded.text, "Gracz 2 oddaje");
  assert.equal(discarded.parts[0].kind, "discard");
});

test("the log shows the bought card and what was paid", async () => {
  const { table } = await opening();
  const card = table.rows[0].cards[0];
  const bought = await logged(
    table,
    { from: "tokens:1", to: "bank", token: "ochre", count: 3 },
    { from: "market:2", to: "cards:1", card: card.id },
  );
  assert.equal(bought.text, "Gracz 2 kupuje kartę, płaci");
  assert.equal(bought.parts[0].pieces[0].card.art, card.art);
});

test("the log shows a reserved card, but never one from a deck", async () => {
  const { table } = await opening();
  const open = await logged(
    table,
    { from: "market:0", to: "reserve:1", card: table.rows[2].cards[0].id },
    { from: "bank", to: "tokens:1", token: "gold", count: 1 },
  );
  assert.equal(open.text, "Gracz 2 rezerwuje kartę, bierze");
  assert.equal(open.parts[0].pieces[0].card.hidden, undefined);

  // Another seat gets no card id; the owner does, and the log still keeps it face down.
  for (const card of [undefined, 0]) {
    const blind = await logged(table, { from: "deck:0", to: "reserve:1", card });
    assert.equal(blind.text, "Gracz 2 rezerwuje zakrytą kartę");
    const [piece] = blind.parts[0].pieces;
    assert.deepEqual(Object.keys(piece.card).sort(), ["art", "cost", "hidden"]);
    assert.equal(piece.card.art, "window-back-1");
  }
});

test("the log names the patron and passes over what nobody did", async () => {
  const { table } = await opening();
  const patron = table.sides[0].cards[0];
  const received = await logged(table, { from: "patrons", to: "patrons:1", patron: patron.id }, { seat: undefined, from: "deck:0", to: "market:0", card: 1 });
  assert.equal(received.text, `Gracz 2 przyjmuje mecenasa: ${patron.title}`);
  assert.equal(received.parts[0].kind, "patron");
});

test("a seat that opens the page late still gets every move", async () => {
  const tables = new Tables();
  const [seat] = await tables.create("gems", [false, true]);
  const first = (await tables.view(seat!.token))!;
  await tables.move(seat!.token, first.version, 0);
  const late = (await tables.view(seat!.token, -1))!;
  assert.deepEqual(late.events.map((e) => e.version), Array.from({ length: late.version }, (_, i) => i + 1));
});

test("the enlarged view of an opponent does not reveal a hidden reserved card", async () => {
  const tables = new Tables();
  const [first, second] = await tables.create("gems", [false, false]);
  const start = (await tables.view(first!.token))!;
  const blind = (start.options as Move[]).findIndex((o) => o.type === "reserveBlind");
  await tables.move(first!.token, start.version, blind);

  const reserved = async (token: string) => {
    const data = (await tables.view(token))!;
    const table = model.buildTable(gems(), data.view, { seat: data.seat, bots: data.bots, options: data.options });
    return model.details(table, 0).sections.find((s: any) => s.key === "reserved").cards;
  };

  const [theirs] = await reserved(second!.token);
  assert.equal(theirs.hidden, true);
  assert.equal(theirs.id, null);
  assert.equal(theirs.title, undefined);
  assert.equal(theirs.points, undefined);
  assert.deepEqual(theirs.cost, []);
  assert.equal(theirs.label, "zakryta karta poziom 1");

  const [mine] = await reserved(first!.token);
  assert.equal(typeof mine.id, "number", "the owner sees the card");
  assert.ok(mine.cost.length > 0);
});
