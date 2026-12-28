// Games written the way the game-inventing skill writes them: a folder with `karta.md`
// (the rules in words) and `gra.mjs` (the engine). The skill's own `stol.mjs` turns a
// folder into one page to play against bots and to try changed numbers and rules.
//
// Neither the skill nor the games are part of this repository: both live in the data
// directory, so a newer skill needs no deploy. The engine is never run on the server.
// Its page is sent with a `sandbox` policy, so it runs in the browser with no access
// to this site: no cookies, no storage, no requests to the API.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// The sandbox is what keeps a page's code away from this site. 'unsafe-eval' (PixiJS builds
// its shaders with it), data: images (the SVG art) and blob: workers add nothing to what an
// inline script inside that sandbox can already do, and nothing opens the network.
export const PAGE_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src data: blob:; worker-src blob:";

// Resolved from dist/src/.
const SCREEN_DIR = fileURLToPath(new URL("../../screen", import.meta.url));
const PIXI_SCRIPT = fileURLToPath(new URL("../../node_modules/pixi.js/dist/pixi.min.js", import.meta.url));

export const ART_NAME = /^[a-z0-9_-]{1,40}$/;
export const MAX_SVG = 300_000;

/** The SVG files of a game, by name. */
export function readArt(folder: string): Record<string, string> {
  const dir = join(folder, "grafika");
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg") && ART_NAME.test(file.slice(0, -4)))
      .map((file) => [file.slice(0, -4), readFileSync(join(dir, file), "utf8")]),
  );
}

export interface CardGame {
  id: string;
  title: string;
  summary: string;
}

export class CardGames {
  readonly #games: string;
  readonly #builder: string;

  constructor(dataDir: string) {
    this.#games = join(dataDir, "gry");
    this.#builder = join(dataDir, "skill", "scripts", "stol.mjs");
  }

  list(): CardGame[] {
    if (!existsSync(this.#builder) || !existsSync(this.#games)) return [];
    return readdirSync(this.#games)
      // A game that did not pass is opened from the workshop, not offered to everybody.
      .filter((id) => this.#folder(id) !== null && this.#result(id)?.passed !== false)
      .sort()
      .map((id) => {
        const card = readFileSync(join(this.#games, id, "karta.md"), "utf8");
        const [heading = "", ...rest] = card.split("\n");
        const summary = rest.join("\n").split("\n## ")[0]!.trim().replace(/\s+/g, " ");
        return { id, title: heading.replace(/^#\s*/, "") || id, summary };
      });
  }

  /** The table page of one game, or null when there is no such game. */
  async page(id: string): Promise<string | null> {
    const folder = this.#folder(id);
    if (folder === null || !existsSync(this.#builder)) return null;
    if (existsSync(join(folder, "ekran.html")) || existsSync(join(folder, "widok.js"))) {
      return this.#notes(id, await this.#screen(id, folder));
    }
    // The builder only joins files into a page. It gets no environment, so no secrets.
    const { stdout } = await run(process.execPath, [this.#builder, folder], {
      env: {},
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return this.#notes(id, stdout);
  }

  /**
   * A game may bring its own screen. `widok.js` draws the board with PixiJS inside the
   * shared shell (screen/), with its SVG art from `grafika/`. `ekran.html` replaces the
   * whole page. Both are filled the way the skill's builder fills its table, and the card
   * texts are taken from that table, so no card parser is needed here.
   */
  async #screen(id: string, folder: string): Promise<string> {
    const { stdout } = await run(process.execPath, [this.#builder, folder], { env: {}, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    const texts = /,OP=(\{.*?\}),esc=/.exec(stdout)?.[1] ?? "{}";
    const scripts = join(this.#builder, "..");
    const read = (file: string): string => readFileSync(file, "utf8");
    const strip = (file: string): string => read(file).replace(/^import .*$/gm, "").replace(/^export /gm, "");
    const inline = (code: string): string => code.replace(/<\/script/g, "<\\/script");
    const module_ = (file: string): string => read(file).trim().replace(/;$/, "");
    const game = module_(join(folder, "gra.mjs")).replace(/^export default /m, `GRY[${JSON.stringify(id)}] = otworz(`);
    const code = [strip(join(scripts, "wspolne.mjs")), strip(join(scripts, "miary.mjs")), "const GRY = {};", `${game});`].join("\n");
    const whole = join(folder, "ekran.html");
    const parts: Record<string, () => string> = {
      KOD: () => inline(code),
      OPISY: () => texts,
    };
    if (!existsSync(whole)) {
      Object.assign(parts, {
        PIXI: () => inline(read(PIXI_SCRIPT)),
        KIT: () => inline(read(join(SCREEN_DIR, "kit.js"))),
        ART: () => JSON.stringify(readArt(folder)).replace(/</g, "\\u003c"),
        WIDOK: () => {
          const drawing = `(() => { ${module_(join(folder, "widok.js")).replace(/^export default /m, "const module_ = ")};\nreturn module_({ PIXI }); })()`;
          // A game the searching bot cannot play brings its own player in bot.js; redrawing keeps it.
          const bot = join(folder, "bot.js");
          return inline(existsSync(bot) ? `Object.assign(${drawing}, { bot: (() => { ${module_(bot).replace(/^export default /m, "const player_ = ")};\nreturn player_; })() })` : drawing);
        },
      });
    }
    const template = read(existsSync(whole) ? whole : join(SCREEN_DIR, "shell.html"));
    // One pass, so that nothing inside an inserted part is taken for a placeholder.
    return template.replace(/\/\*(PIXI|KOD|OPISY|ART|KIT|WIDOK)\*\//g, (all, key: string) => parts[key]?.() ?? all);
  }

  #result(id: string): { passed?: boolean; problems?: string[]; hiddenRoles?: boolean } | null {
    try {
      return JSON.parse(readFileSync(join(this.#games, id, "wynik.json"), "utf8"));
    } catch {
      return null;
    }
  }

  /** What a player has to know before trusting the table, above the game. */
  #notes(id: string, html: string): string {
    const result = this.#result(id);
    const notes: string[] = [];
    if (result?.passed === false) {
      const list = (result.problems ?? []).slice(0, 8).map((p) => `<li>${escapeHtml(p)}</li>`).join("");
      notes.push(`<b>Ta gra nie przeszła sprawdzenia.</b> Co jest źle:<ul style="list-style:disc;padding-left:20px">${list}</ul>`);
    }
    if (result?.hiddenRoles) notes.push("Boty nie rozmawiają i nie blefują. Z ludźmi ta gra może przebiegać inaczej.");
    const banner = notes.length
      ? `<div style="border:2px solid var(--zle);border-radius:12px;padding:10px 14px;margin-bottom:12px">${notes.join("<br>")}</div>`
      : "";
    if (!html.includes("<main>")) {
      const short = [
        result?.passed === false ? `<b title="${escapeHtml((result.problems ?? []).join("\n")).replace(/"/g, "&quot;")}" style="color:#ff8a80">Silnik nie przeszedł sprawdzenia (najedź, żeby zobaczyć)</b>` : "",
        result?.hiddenRoles ? "<small>Boty nie blefują.</small>" : "",
      ].join(" ");
      return html.replace('<div id="warn"></div>', () => `<div id="warn">${short}</div>`);
    }
    return html.replace("<main>", () => `<main><p><a href="/warsztat.html">← Warsztat</a> · <a href="/">Wszystkie gry</a></p>${banner}`);
  }

  #folder(id: string): string | null {
    if (!ID.test(id)) return null;
    const folder = join(this.#games, id);
    return existsSync(join(folder, "gra.mjs")) && existsSync(join(folder, "karta.md")) ? folder : null;
  }
}
