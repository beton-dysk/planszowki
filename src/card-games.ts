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
import { promisify } from "node:util";

const run = promisify(execFile);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export const PAGE_POLICY =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com";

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
    // The builder only joins files into a page. It gets no environment, so no secrets.
    const { stdout } = await run(process.execPath, [this.#builder, folder], {
      env: {},
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return this.#notes(id, stdout);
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
    return html.replace("<main>", () => `<main><p><a href="/warsztat.html">← Warsztat</a> · <a href="/">Wszystkie gry</a></p>${banner}`);
  }

  #folder(id: string): string | null {
    if (!ID.test(id)) return null;
    const folder = join(this.#games, id);
    return existsSync(join(folder, "gra.mjs")) && existsSync(join(folder, "karta.md")) ? folder : null;
  }
}
