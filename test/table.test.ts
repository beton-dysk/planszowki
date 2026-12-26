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

test("costs are listed in the order of the symbols, whatever order the card data has", () => {
  const symbols = gems().symbols;
  assert.deepEqual(model.inOrder(symbols, ["soot", "other", "cinnabar", "ochre"]), ["cinnabar", "ochre", "soot", "other"]);
  const view = { patrons: [{ id: 1, name: "x", need: { soot: 1, cinnabar: 2, malachite: 3 } }] };
  const [card] = model.buildTable(gems(), view, { seat: 0 }).sides[0].cards;
  assert.deepEqual(card.cost, [["cinnabar", 2], ["malachite", 3], ["soot", 1]]);
});

test("the missing amounts count own card discounts, tokens and the wild token", () => {
  const cost = [["cinnabar", 3], ["lapis", 5], ["ochre", 1]];
  const discounts = { cinnabar: 2, ochre: 4 };
  const short = (tokens: object) => model.shortfall(cost, { discounts, tokens, wild: ["gold"] });

  assert.deepEqual(short({ lapis: 2 }), { cinnabar: 1, lapis: 3 });
  assert.deepEqual(short({ lapis: 2, gold: 3 }), { cinnabar: 1, lapis: 3 }, "three of four covered: still short");
  assert.deepEqual(short({ lapis: 2, gold: 4 }), {}, "the wild tokens cover the rest");
  assert.deepEqual(short({ cinnabar: 1, lapis: 5 }), {});
});

test("cards of the viewing seat and the market say what that seat is missing", () => {
  const card = (id: number, bonus: string, cost: object) => ({ id, tier: 0, bonus, points: 0, cost });
  const view = {
    market: [[card(1, "lapis", { lapis: 2, cinnabar: 1 })]],
    patrons: [{ id: 9, name: "x", points: 3, need: { cinnabar: 2 } }],
    players: [
      { tokens: { lapis: 1, cinnabar: 3 }, cards: [card(2, "lapis", {})], reserved: [card(3, "lapis", { soot: 1 })], patrons: [], score: 0 },
      { tokens: {}, cards: [], reserved: [card(4, "lapis", { soot: 1 })], patrons: [], score: 0 },
    ],
  };
  const table = model.buildTable(gems(), view, { seat: 0 });
  assert.deepEqual(table.rows[0].cards[0].missing, {}, "a lapis card and a lapis token pay two");
  assert.deepEqual(table.sides[0].cards[0].missing, { cinnabar: 2 }, "a patron asks for cards, not tokens");
  assert.deepEqual(table.players[0].hands[0].cards[0].missing, { soot: 1 });
  assert.equal(table.players[1].hands[0].cards[0].missing, undefined, "nothing is judged for another seat");
  assert.deepEqual(table.columns, ["cinnabar", "lapis", "malachite", "ochre", "soot"], "a place per resource");
});

test("when most of the market can be bought, the rest is dimmed instead of framing", () => {
  const card = (id: number) => ({ id, tier: 0, bonus: "lapis", points: 0, cost: { lapis: 1 } });
  const view = { market: [[card(1), card(2), card(3), card(4)]] };
  const cards = (buyable: number[]) => {
    const options = buyable.map((id) => ({ type: "buy", card: id }));
    return model.buildTable(gems(), view, { seat: 0, options }).rows[0].cards;
  };
  assert.deepEqual(cards([1, 2]).map((c: any) => [c.glow, c.dim ?? false]), [
    [true, false],
    [true, false],
    [false, false],
    [false, false],
  ]);
  assert.deepEqual(cards([1, 2, 3]).map((c: any) => [c.glow, c.dim]), [
    [false, false],
    [false, false],
    [false, false],
    [false, true],
  ]);
});

test("a deck gets thicker with the cards left", () => {
  const layers = [0, 3, 13, 23].map(model.deckLayers);
  assert.deepEqual(layers, [0, 1, 3, 5]);
});

test("symbols are drawn in the colour that reads on their resource", () => {
  const colours = Object.values(gems().symbols).map((s: any) => model.onColor(s.color, "#F3EDE0", "#1C1A22"));
  assert.deepEqual(colours, ["#F3EDE0", "#F3EDE0", "#1C1A22", "#1C1A22", "#F3EDE0", "#1C1A22"]);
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

const resources = ["cinnabar", "lapis", "malachite", "ochre", "soot"];
/** A two-seat gems view with the given bank and own tokens. */
const holding = (bank: number, tokens: Record<string, number>) => ({
  bank: Object.fromEntries([...resources, "gold"].map((id) => [id, bank])),
  market: [[], [], []],
  patrons: [{ id: 1, name: "a", points: 3, need: {} }],
  players: [0, 1].map((seat) => ({
    score: 0,
    tokens: Object.fromEntries([...resources, "gold"].map((id) => [id, seat ? 0 : (tokens[id] ?? 0)])),
    reserved: [],
    cards: [],
    patrons: [],
  })),
});

test("every resource keeps a column, the wild one last, with nothing and with a lot", () => {
  for (const tokens of [{}, { gold: 1, soot: 7 }] as Record<string, number>[]) {
    const table = model.buildTable(gems(), holding(4, tokens), { seat: 0, options: [] });
    const columns = model.resourceColumns(table);
    assert.deepEqual(columns.map((c: any) => c.id), [...resources, "gold"]);
    assert.deepEqual(columns.map((c: any) => c.pile), [true, true, true, true, true, false]);
  }
});

test("the limits of the presentation reach the table, and every award has a place", () => {
  const table = model.buildTable(gems(), holding(4, {}), { seat: 0, options: [] });
  const me = table.players[0];
  assert.equal(me.banks[0].limit, 10);
  assert.equal(me.hands[0].limit, 3);
  assert.equal(model.awardPlaces(table, me.awards[0]), 1);
});

test("a stack is marked from the pair threshold, with the accent only when two can be taken", () => {
  const options = [{ type: "takeTwo", color: "lapis" }, { type: "take", colors: ["cinnabar", "lapis"] }];
  const mark = (n: number, id: string) => {
    const table = model.buildTable(gems(), holding(n, {}), { seat: 0, options });
    const [bank] = table.banks;
    return model.pairMark(table, bank, bank.tokens.find((t: any) => t.id === id));
  };
  assert.equal(mark(3, "lapis"), null);
  assert.equal(mark(4, "lapis"), "now");
  assert.equal(mark(4, "cinnabar"), "reached");
  assert.equal(mark(5, "gold"), null, "a wild token is never taken in pairs");
});

test("a presentation without hints marks no pair and no limit", () => {
  const plain = gems();
  for (const zone of plain.zones) {
    delete zone.pair;
    for (const part of zone.parts ?? []) delete part.limit;
  }
  const table = model.buildTable(plain, holding(7, {}), { seat: 0, options: [] });
  assert.equal(table.players[0].banks[0].limit, undefined);
  assert.equal(model.pairMark(table, table.banks[0], table.banks[0].tokens[0]), null);
});

/** A gems view of two seats: seat 0 owns `mine`, seat 1 owns `theirs` and may hold hidden cards. */
const race = (over: { patrons?: any[]; market?: any[]; players?: any[] }) => ({
  bank: {},
  market: [over.market ?? [], [], []],
  patrons: over.patrons ?? [],
  players: [0, 1].map((seat) => ({ score: 0, tokens: {}, reserved: [], cards: [], patrons: [], ...over.players?.[seat] })),
});
const patron = (id: number, need: Record<string, number>) => ({ id, name: `p${id}`, points: 3, need });
const owned = (bonus: string, n: number, from = 100) =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, tier: 0, bonus, points: 0, cost: {} }));
const read = (view: unknown, seat = 0) => model.buildTable(gems(), view, { seat, options: [] });

test("an award shows each requirement on its own, and a taken one leaves its place empty", () => {
  const need = { cinnabar: 3, lapis: 3, ochre: 2 };
  const table = read(
    race({
      patrons: [patron(7, need), patron(2, { soot: 4 })],
      players: [{ cards: [...owned("cinnabar", 5), ...owned("lapis", 1, 200)] }, { patrons: [patron(5, {})] }],
    }),
  );
  const [side] = table.sides;
  assert.equal(side.award, true);
  const slots = model.awardSlots(table, side);
  assert.deepEqual(slots.map((s: any) => [s.id, Boolean(s.card)]), [[2, true], [5, false], [7, true]]);
  assert.deepEqual(model.awardNeeds(table, slots[2].card), [
    { id: "cinnabar", need: 3, have: 3 },
    { id: "lapis", need: 3, have: 1 },
    { id: "ochre", need: 2, have: 0 },
  ]);
});

test("the score is marked only when the next move can reach the goal", () => {
  const window = (points: number, cost: Record<string, number>) => ({ id: 1, tier: 2, bonus: "soot", points, cost });
  const near = (player: any, more: Parameters<typeof race>[0] = {}) => read(race({ ...more, players: [{}, player] })).players[1].near;
  assert.equal(near({ score: 15 }), true);
  assert.equal(near({ score: 14 }), false, "nothing to take");
  assert.equal(near({ score: 10, tokens: { lapis: 3 } }, { market: [window(5, { lapis: 3 })] }), true);
  assert.equal(near({ score: 10, tokens: { lapis: 2, gold: 1 } }, { market: [window(5, { lapis: 3 })] }), true, "gold pays too");
  assert.equal(near({ score: 10, tokens: { lapis: 2 } }, { market: [window(5, { lapis: 3 })] }), false, "cannot pay");
  assert.equal(near({ score: 12, cards: owned("soot", 3) }, { patrons: [patron(1, { soot: 4 })], market: [window(0, {})] }), true, "a card completes an award");
  assert.equal(near({ score: 12, cards: owned("soot", 4) }, { patrons: [patron(1, { soot: 4 })] }), true, "an award is waiting");
  assert.equal(near({ score: 10, reserved: [{ id: null, tier: 2 }], tokens: { lapis: 9 } }), false, "a hidden card is not counted");
});

test("the token limit is flagged only once it is reached", () => {
  const limit = (tokens: Record<string, number>) => model.buildTable(gems(), holding(4, tokens), { seat: 0, options: [] }).players[0].atLimit;
  assert.equal(limit({ soot: 9 }), false);
  assert.equal(limit({ soot: 9, gold: 1 }), true);
});

test("without a score goal the score is never marked", () => {
  const plain = gems();
  for (const zone of plain.zones) for (const part of zone.parts ?? []) delete part.goal;
  const table = model.buildTable(plain, race({ players: [{ score: 99 }] }), { seat: 0, options: [] });
  assert.equal(table.players[0].goal, undefined);
  assert.equal(table.players[0].near, false);
});

test("the strip holds every move of the others since the previous turn", () => {
  const list = [1, 0, 1, 2, 3].map((seat, version) => ({ seat, version, parts: [] as any[] }));
  const seats = (entries: any[]) => entries.map((e) => e.seat);
  assert.deepEqual(seats(log.sinceMyTurn(list, 0, true)), [1, 2, 3], "a whole round");
  assert.deepEqual(seats(log.sinceMyTurn([...list, { seat: 0, parts: [] }], 0, true)), [1, 2, 3], "a turn of two moves");
  assert.deepEqual(seats(log.sinceMyTurn([...list, { seat: 0, parts: [] }], 0, false)), [], "nobody has moved yet");
  assert.deepEqual(seats(log.sinceMyTurn(list.slice(0, 1), 0, true)), [1], "before the first turn");

  const back = { kind: "discard", words: "oddaje", pieces: [{ kind: "token", id: "a", count: 1 }] };
  const turn = log.sinceMyTurn([{ seat: 1, parts: [back] }, { seat: 1, parts: [back] }], 0, true);
  assert.equal(turn.length, 1, "the moves of one turn are one entry");
  assert.deepEqual(turn[0].parts, [{ ...back, pieces: [{ kind: "token", id: "a", count: 2 }] }]);
});

test("the turn hint names each kind of move once, without resources", () => {
  const options = ["Weź: a, b", "Weź 2× a", "Kup: x", "Zarezerwuj: x", "Kup z rezerwy: y"].map((label) => ({ label }));
  assert.equal(model.turnHint(options), "Weź, kup albo zarezerwuj");
  assert.equal(model.turnHint(options.slice(0, 2)), "Weź");
  assert.equal(model.turnHint([]), "");
});
