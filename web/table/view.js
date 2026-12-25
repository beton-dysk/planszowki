// The seat page with a canvas table: the canvas fills the window, and a folding menu keeps
// the same game as text, with a button for every legal move. Game data only goes in as text.
import { describe } from "../animate.js";
import { el, optionLabel, tree } from "../render.js";
import { buildTable, findCard, parseZone, sameZone } from "./model.js";
import { createScene } from "./scene.js";

/** Sentences the log keeps. */
const LOG_LINES = 8;

/**
 * Returns `{ node, draw, destroy }`, or throws when the browser cannot draw the canvas.
 * `presentation` is the game's presentation file.
 */
export async function createBoard(presentation) {
  const stage = el("div", { className: "board-stage" });
  const summary = el("summary", {}, "Ruchy");
  const heading = el("h2");
  const state = el("p");
  const moves = el("div", { className: "options" });
  const lines = el("ul", { className: "log" });
  const rest = el("div");
  const drawer = el(
    "details",
    { className: "drawer" },
    summary,
    el(
      "div",
      { className: "drawer-body" },
      el("a", { href: "/" }, "← Planszówki"),
      heading,
      state,
      moves,
      rest,
      el("h3", {}, "Co się działo"),
      lines,
    ),
  );
  // The drawer is closed most of the time, so news are announced from here.
  const news = el("p", { className: "sr-only" });
  news.setAttribute("aria-live", "polite");
  const node = el("div", { className: "board" }, stage, drawer, news);
  // The scene measures its host, so it has to be on the page.
  document.body.append(node);
  let scene;
  try {
    scene = await createScene(stage, { game: presentation.game, openList: () => (drawer.open = true) });
  } catch (error) {
    node.remove();
    throw error;
  }
  let previous = null;
  let gone = false;

  return {
    node,

    /** `play(index)` sends a move; `fresh` are the moves not shown yet. */
    async draw(data, { fresh, play, name, status }) {
      const table = buildTable(presentation, data.view, data);
      if (fresh.length) {
        scene.lock();
        drawer.open = false;
        for (const button of moves.querySelectorAll("button")) button.disabled = true;
        const zoneTitle = (zone) =>
          [...table.zoneTitles].find(([key]) => sameZone(key, parseZone(zone).base))?.[1] ?? "";
        const card = (event, id) => (findCard(table, event, id) ?? (previous && findCard(previous, event, id)))?.label;
        const said = fresh.flatMap(({ events }) => describe(events, { name, symbols: presentation.symbols, card, zoneTitle }));
        for (const sentence of said) lines.append(el("li", {}, sentence));
        while (lines.children.length > LOG_LINES) lines.firstChild.remove();
        news.textContent = said.join(" ");
        await scene.animate(fresh, table);
      }
      if (gone) return;
      previous = table;
      const info = { version: data.version, toMove: data.toMove, result: data.result, status, play };
      await scene.show(table, info, fresh);
      if (gone) return;
      heading.textContent = data.game.title;
      state.replaceChildren(`Jesteś: gracz ${data.seat + 1}. `, el("strong", {}, status));
      if (!fresh.length) news.textContent = status;
      else news.textContent += ` ${status}`;
      summary.textContent = data.options.length ? `Ruchy (${data.options.length})` : "Ruchy";
      moves.replaceChildren(
        ...data.options.map((option, index) => {
          const button = el("button", { type: "button" }, optionLabel(option, index));
          button.addEventListener("click", () => {
            drawer.open = false;
            scene.lock();
            play(index);
          });
          return button;
        }),
      );
      rest.replaceChildren(...(Object.keys(table.rest).length ? [tree(table.rest, presentation.labels)] : []));
    },

    destroy() {
      gone = true;
      scene.destroy();
      node.remove();
    },
  };
}
