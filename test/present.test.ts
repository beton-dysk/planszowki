import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkPresentation } from "../src/present/schema.js";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

const web = (file: string): string => readFileSync(new URL(`../../web/${file}`, import.meta.url), "utf8");
const gems = (): any => JSON.parse(web("present/gems.json"));

test("the gems presentation is valid", () => {
  assert.deepEqual(checkPresentation(gems()), []);
});

test("unsafe or unknown values are rejected", () => {
  const changes: [string, (p: any) => void][] = [
    ["css colour", (p) => (p.symbols.lapis.color = "url(https://x/y)")],
    ["named colour", (p) => (p.symbols.lapis.color = "red;background:url(x)")],
    ["own icon", (p) => (p.symbols.lapis.icon = "M0 0h24")],
    ["inherited icon", (p) => (p.symbols.lapis.icon = "toString")],
    ["markup in a name", (p) => (p.symbols.lapis.name = "<img src=x onerror=alert(1)>")],
    ["long title", (p) => (p.zones[0].title = "a".repeat(61))],
    ["prototype key", (p) => (p.zones[0].key = "__proto__")],
    ["html field", (p) => (p.zones[0].html = "x")],
    ["style field", (p) => (p.cards.window.style = "color:red")],
    ["zone type", (p) => (p.zones[0].type = "html")],
    ["nested players", (p) => (p.zones[3].parts[0] = p.zones[3])],
    ["card style", (p) => (p.zones[1].card = "nope")],
    ["version", (p) => (p.version = 2)],
  ];
  for (const [name, change] of changes) {
    const p = gems();
    change(p);
    assert.notDeepEqual(checkPresentation(p), [], name);
  }
  for (const value of [null, [], "x", {}]) assert.notDeepEqual(checkPresentation(value), []);
});

test("the server serves a presentation only when it passes the schema", async (t) => {
  t.mock.method(console, "error", () => {});
  const dir = mkdtempSync(join(tmpdir(), "present-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "present"));
  writeFileSync(join(dir, "present", "good.json"), web("present/gems.json"));
  writeFileSync(join(dir, "present", "bad.json"), JSON.stringify({ ...gems(), css: "x" }));
  writeFileSync(join(dir, "present", "broken.json"), "{");
  const server = createApp(dir);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const status = async (path: string) => (await fetch(base + path)).status;
  assert.equal(await status("/present/good.json"), 200);
  assert.equal(await status("/present/bad.json"), 404);
  assert.equal(await status("/%70resent/bad.json"), 404);
  assert.equal(await status("/present/broken.json"), 404);
});

/** Just enough of the DOM for render.js; strings stay strings. */
class Node {
  children: (Node | string)[] = [];
  attributes: Record<string, string> = {};
  [property: string]: unknown;
  click?: () => void;
  constructor(readonly tag: string) {}
  append(...children: (Node | string)[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(_type: string, listener: () => void): void {
    this.click = listener;
  }
  get text(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.text)).join(" ");
  }
  all(match: (n: Node) => boolean): Node[] {
    const below = this.children.flatMap((c) => (typeof c === "string" ? [] : c.all(match)));
    return match(this) ? [this, ...below] : below;
  }
}

Object.defineProperty(globalThis, "document", {
  value: { createElement: (tag: string) => new Node(tag), createElementNS: (_: string, tag: string) => new Node(tag) },
  configurable: true,
});
const render = await import(new URL("../../web/render.js", import.meta.url).href);

test("a gems view becomes cards and tokens whose clicks pick legal moves", async () => {
  const tables = new Tables();
  const [seat] = await tables.create("gems", [false, true]);
  const data = (await tables.view(seat!.token))!;
  const picked: number[][] = [];
  const { node, reached } = render.renderTable(gems(), data.view, {
    seat: data.seat,
    bots: data.bots,
    options: data.options,
    pick: (indexes: number[]) => picked.push(indexes),
  });
  const cards = node.all((n: Node) => String(n.className).startsWith("card ") || n.className === "card");
  assert.ok(cards.length >= 12 + 3 + 3, "market, decks and patrons");
  assert.equal(reached.size, data.options.length, "every opening move can be made on the table");

  const lapis = node.all((n: Node) => n.tag === "button" && /^lazuryt: /.test(n.attributes["aria-label"] ?? ""))[0]!;
  lapis.click!();
  assert.ok(picked[0]!.length > 1);
  for (const index of picked[0]!) assert.match((data.options[index] as { label: string }).label, /lazuryt/);
  assert.doesNotMatch(node.text, /[{}]|cinnabar|deckSizes/);
});

test("the events of a bot move become a Polish sentence", async () => {
  const tables = new Tables();
  const [seat] = await tables.create("gems", [false, true]);
  const first = (await tables.view(seat!.token))!;
  const take = (first.options as { type: string }[]).findIndex((o) => o.type === "take");
  const after = await tables.move(seat!.token, first.version, take);
  const { describe } = await import(new URL("../../web/animate.js", import.meta.url).href);
  const name = (s: number) => `gracz ${s + 1}${s === 1 ? " (bot)" : " (ty)"}`;
  const lines: string[] = after.events.flatMap((move) => describe(move.events, { name, symbols: gems().symbols }));
  assert.match(lines[0]!, /^Gracz 1 \(ty\) – bierze: 1× \p{L}+/u);
  assert.ok(lines.some((line) => line.startsWith("Gracz 2 (bot) – ")));
  assert.doesNotMatch(lines.join(" "), /cinnabar|lapis|malachite|ochre|soot|market|reserve|tokens/);
});

test("unexpected and hostile data stays readable text", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const view = { bank: 7, market: [[{ id: 1, name: hostile }]], patrons: [{ id: 2, name: hostile }], extra: { a: hostile }, players: [3] };
  const { node } = render.renderTable(gems(), view, { seat: 0, options: [], pick: () => {} });
  assert.match(node.text, /onerror/);
  assert.match(node.text, /extra/);
  assert.equal(node.all((n: Node) => n.tag === "img").length, 0);
  assert.doesNotMatch(node.text, /\{"/);
  assert.equal(render.optionLabel({ type: "take", colors: ["a", "b"] }, 0), "Ruch 1: ruch: take, kolory: a, b");
});

test("the page scripts never insert HTML", () => {
  for (const file of ["app.js", "render.js", "animate.js"]) {
    assert.doesNotMatch(web(file), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|cssText/, file);
  }
});
