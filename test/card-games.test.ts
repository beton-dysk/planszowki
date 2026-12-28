// The table pages of games with a rule card, built by a stand-in for the skill's builder.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CardGames } from "../src/card-games.js";
import { DesignApi } from "../src/design-api.js";
import { GenerateApi } from "../src/generate-api.js";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

test("card games are listed and served in a sandbox, without the server's secrets", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "card-games-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(new CardGames(dir).list(), []);
  mkdirSync(join(dir, "skill", "scripts"), { recursive: true });
  mkdirSync(join(dir, "gry", "noc"), { recursive: true });
  mkdirSync(join(dir, "gry", "half"), { recursive: true });
  writeFileSync(
    join(dir, "skill", "scripts", "stol.mjs"),
    "process.stdout.write(`<p>${process.argv[2].split('/').at(-1)} ${process.env.GENERATE_PASSWORD ?? 'none'}</p>`);",
  );
  writeFileSync(join(dir, "gry", "noc", "karta.md"), "# Nocna zmiana\n\nZłodziej i straż.\n\n## Strony\n");
  writeFileSync(join(dir, "gry", "noc", "gra.mjs"), "export default () => ({});\n");
  writeFileSync(join(dir, "gry", "half", "karta.md"), "# Bez silnika\n");

  process.env.GENERATE_PASSWORD = "haslo";
  const designs = new DesignApi({ dataDir: dir });
  const server = createApp(undefined, new Tables(), designs, new GenerateApi(designs));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.deepEqual(await (await fetch(`${base}/api/stoly`)).json(), [{ id: "noc", title: "Nocna zmiana", summary: "Złodziej i straż." }]);
  const page = await fetch(`${base}/stol/noc`);
  assert.equal(await page.text(), "<p>noc none</p>");
  assert.match(page.headers.get("content-security-policy")!, /^sandbox allow-scripts;/);
  assert.doesNotMatch(page.headers.get("content-security-policy")!, /allow-same-origin/);
  for (const path of ["/stol/half", "/stol/..%2Fnoc", "/stol/nope"]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test("a game with its own screen is served with the engine and the texts filled in", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "card-screen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "skill", "scripts"), { recursive: true });
  mkdirSync(join(dir, "gry", "noc"), { recursive: true });
  const scripts = join(dir, "skill", "scripts");
  writeFileSync(join(scripts, "stol.mjs"), 'process.stdout.write(`const $=1,OP={"noc":{"opis":"x"}},esc=2;`);');
  writeFileSync(join(scripts, "wspolne.mjs"), "import x from 'y';\nexport const otworz = (m) => m;\n");
  writeFileSync(join(scripts, "miary.mjs"), "export const zbierz = 1;\n");
  writeFileSync(join(dir, "gry", "noc", "karta.md"), "# Noc\n");
  writeFileSync(join(dir, "gry", "noc", "gra.mjs"), "export default () => ({});\n");
  writeFileSync(join(dir, "gry", "noc", "ekran.html"), "<main><script>/*KOD*/;OP=/*OPISY*/</script>");
  const html = (await new CardGames(dir).page("noc"))!;
  assert.match(html, /const otworz = \(m\) => m;/);
  assert.match(html, /GRY\["noc"\] = otworz\(\(\) => \(\{\}\)\);/);
  assert.match(html, /OP=\{"noc":\{"opis":"x"\}\}/);
  assert.doesNotMatch(html, /import x/);
});

test("a game with a drawing gets the shared shell, PixiJS and its pictures", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "card-draw-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = join(dir, "skill", "scripts");
  const game = join(dir, "gry", "noc");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(game, "grafika"), { recursive: true });
  writeFileSync(join(scripts, "stol.mjs"), 'process.stdout.write(`const $=1,OP={"noc":{}},esc=2;`);');
  writeFileSync(join(scripts, "wspolne.mjs"), "export const otworz = (m) => m;\n");
  writeFileSync(join(scripts, "miary.mjs"), "export const zbierz = 1;\n");
  writeFileSync(join(game, "karta.md"), "# Noc\n");
  writeFileSync(join(game, "gra.mjs"), "export default () => ({});\n");
  writeFileSync(join(game, "widok.js"), "export default () => ({ draw() { return '</script>'; } });\n");
  writeFileSync(join(game, "grafika", "kot.svg"), "<svg viewBox='0 0 64 64'></svg>");
  const html = (await new CardGames(dir).page("noc"))!;
  assert.match(html, /const WIDOK=\(\(\) => \{ const module_ = \(\) =>/);
  assert.match(html, /"kot":"\\u003csvg/);
  assert.match(html, /PIXI/);
  assert.match(html, /function makeKit/);
  assert.match(html, /return '<\\\/script>'/);
  // Only the two script elements of the shell itself: nothing inserted may close them early.
  assert.equal(html.match(/<\/script>/g)!.length, 2);
});
