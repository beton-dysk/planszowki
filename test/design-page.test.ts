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
import { GenerateApi } from "../src/generate-api.js";
import { fakeProvider } from "../src/llm/provider.js";
import { createApp } from "../src/server.js";
import { DesignStore } from "../src/store.js";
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

/** Just enough of the DOM for design.js. Text is only ever stored as text. */
class Node {
  children: (Node | string)[] = [];
  parent: Node | null = null;
  root = false;
  value = "";
  disabled = false;
  [property: string]: unknown;
  #listeners: Record<string, (event: unknown) => unknown> = {};
  constructor(readonly tag: string) {}
  append(...children: (Node | string)[]): void {
    for (const child of children) if (typeof child !== "string") child.parent = this;
    this.children.push(...children);
  }
  replaceChildren(...children: (Node | string)[]): void {
    for (const child of this.children) if (typeof child !== "string") child.parent = null;
    this.children = [];
    this.append(...children);
  }
  get isConnected(): boolean {
    return this.root || (this.parent?.isConnected ?? false);
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(" ");
  }
  set textContent(text: string) {
    this.replaceChildren(text);
  }
  addEventListener(type: string, listener: (event: unknown) => unknown): void {
    this.#listeners[type] = listener;
  }
  fire(type: string): unknown {
    return this.#listeners[type]?.({ preventDefault() {} });
  }
  focus(): void {}
  find(match: (node: Node) => boolean): Node | undefined {
    if (match(this)) return this;
    for (const child of this.children) {
      const found = typeof child === "string" ? undefined : child.find(match);
      if (found) return found;
    }
    return undefined;
  }
}

test("the page generates a game: failure, retry, progress, tokens and a link to play", async (t) => {
  t.mock.method(console, "error", () => {});
  const source = readFileSync(new URL("../../src/games/example/rules.ts", import.meta.url), "utf8");
  const scenarioTest = `
    import type { ScenarioTest } from "../../core/types.js";
    export const scenario: ScenarioTest = (t) => {
      t.assert(t.view(t.start(2), 0).hand.length === 3, "everybody gets 3 cards");
    };
  `;
  // Two malformed replies fail the first generation; the retry succeeds.
  const replies = [
    "<b>",
    "<b>",
    JSON.stringify({ source }),
    JSON.stringify({ tests: [{ id: "deal", source: scenarioTest }] }),
  ];
  const id = "00000000-0000-0000-0000-000000000001";
  const at = new Date().toISOString();
  new DesignStore(dataDir).save({
    id,
    createdAt: at,
    updatedAt: at,
    provider: "fake",
    description: "Gra.",
    step: { kind: "done", card: { ...gems, scenarios: [{ ...gems.scenarios[0]!, id: "deal", confirmed: true }] } },
    tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 },
    error: null,
  });
  const designs = new DesignApi({
    password: "haslo",
    dataDir,
    providers: { fake: (log) => fakeProvider(() => replies.shift()!, log) },
  });
  const generator = new GenerateApi(designs, { gates: { games: 2 }, bot: { games: 2, playouts: 2 } });
  const server = createApp(undefined, undefined, designs, generator);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const main = new Node("main");
  main.root = true;
  const errorBox = new Node("p");
  const realFetch = globalThis.fetch;
  const storage = new Map<string, string>();
  const globals = {
    document: {
      getElementById: (name: string) => (name === "main" ? main : errorBox),
      createElement: (tag: string) => new Node(tag),
    },
    window: { addEventListener() {} },
    location: { hash: `#d=${id}` },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    confirm: () => true,
    fetch: (path: string, init?: RequestInit) => realFetch(base + path, init),
  };
  const before = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  t.after(() => {
    for (const [key, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });

  const until = async (check: () => Node | undefined | boolean): Promise<Node> => {
    for (let i = 0; i < 1200; i++) {
      const found = check();
      if (found) return found as Node;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`timed out on: ${errorBox.textContent} ${main.textContent}`);
  };
  const byText = (tag: string, text: string) => () => main.find((n) => n.tag === tag && n.textContent === text);
  const click = async (text: string) => (await until(byText("button", text))).fire("click");

  await import(new URL("../../web/design.js", import.meta.url).href);
  const input = await until(() => main.find((n) => n.tag === "input"));
  input.value = "haslo";
  await main.find((n) => n.tag === "form")!.fire("submit");

  await click("Wygeneruj grę");
  await until(byText("button", "Spróbuj ponownie"));
  assert.match(main.textContent, /Model odpowiedział w złym formacie/);

  await click("Spróbuj ponownie");
  assert.match(main.textContent, /Generowanie trwa/);
  await until(byText("button", "Opublikuj i zagraj z botami"));
  assert.match(main.textContent, /Losowe partie: ✓ gotowe/);
  assert.match(main.textContent, /Partie próbne: ✓ gotowe/);
  assert.match(main.textContent, /Razem tokenów: \d+/);
  // The third call asks for a presentation; there is no reply left for it.
  assert.match(main.textContent, /Wywołania modelu: 3\./);

  await click("Opublikuj i zagraj z botami");
  const link = await until(byText("a", "Otwórz stół i graj →"));
  const token = /^\/#s=(.+)$/.exec(link.href as string)![1];
  const seat = await realFetch(`${base}/api/seat`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(seat.status, 200);
  assert.equal(errorBox.textContent, "");
});
