// The seat page with a canvas table: the canvas fills the window, and a folding menu keeps
// the same game as text, with a button for every legal move. Game data only goes in as text.
import { el, icon, optionLabel, tree } from "../render.js";
import { entries, entryText, sinceMyTurn } from "./log.js";
import { buildTable } from "./model.js";
import { createScene } from "./scene.js";

/** How long the news of a new patron stays. */
const ANNOUNCE_MS = 4000;
/** Pictures of one kind of token in a log entry. */
const MAX_TOKENS = 10;

/**
 * Returns `{ node, draw, destroy }`, or throws when the browser cannot draw the canvas.
 * `presentation` is the game's presentation file.
 */
export async function createBoard(presentation) {
  const stage = el("div", { className: "board-stage" });
  const summary = el("summary", {}, "Co mogę zrobić");
  const heading = el("h2");
  const state = el("p");
  const moves = el("div", { className: "options" });
  const lines = el("ol", { className: "history-list" });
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
    ),
  );
  // The whole game, the newest move first.
  const history = el(
    "details",
    { className: "history" },
    el("summary", {}, "Historia"),
    el("div", { className: "drawer-body" }, el("h3", {}, "Co się działo"), lines),
  );
  drawer.addEventListener("toggle", () => drawer.open && (history.open = false));
  history.addEventListener("toggle", () => history.open && (drawer.open = false));
  const announce = el("button", { type: "button", className: "announce", hidden: true });
  // The drawer is closed most of the time, so news are announced from here.
  const news = el("p", { className: "sr-only" });
  news.setAttribute("aria-live", "polite");
  // The two buttons stand together above the own area; the scene says where that is.
  const controls = el("div", { className: "controls" }, drawer, history);
  const node = el("div", { className: "board" }, stage, controls, announce, news);

  const placeControls = (spot) => {
    controls.classList.toggle("above", spot !== null);
    if (!spot) return;
    controls.style.setProperty("--right", `${spot.right}px`);
    controls.style.setProperty("--bottom", `${spot.bottom}px`);
  };
  // The scene measures its host, so it has to be on the page.
  document.body.append(node);
  let scene;
  try {
    scene = await createScene(stage, { game: presentation.game, openList: () => (drawer.open = true), onLayout: placeControls });
  } catch (error) {
    node.remove();
    throw error;
  }
  let previous = null;
  let gone = false;
  /** The newest move in the log. */
  let logged = 0;
  /** Every entry of the log, the oldest first. */
  const log = [];
  let announceTimer;

  const asset = (art) => `/assets/${presentation.game}/${art}.svg`;

  /** A picture of the log; pigments have no names here. */
  const picture = (piece) => {
    if (piece.kind === "token") {
      const symbol = presentation.symbols[piece.id];
      return Array.from({ length: Math.min(piece.count, MAX_TOKENS) }, () =>
        symbol?.art ? el("img", { className: "history-token", src: asset(symbol.art), alt: "żeton" }) : icon(symbol),
      );
    }
    const { card } = piece;
    const box = el("span", { className: card.hidden ? "history-card hidden-card" : "history-card" });
    if (card.art) box.append(el("img", { src: asset(card.art), alt: card.hidden ? "zakryta karta" : "karta" }));
    else box.append(card.hidden ? "?" : "");
    if (card.points) box.append(el("b", {}, String(card.points)));
    return [box];
  };

  const line = (entry, name) => {
    const who = name(entry.seat);
    return el(
      "li",
      {},
      el("strong", {}, `${who[0].toUpperCase()}${who.slice(1)}`),
      ...entry.parts.map((part) => el("span", {}, ` ${part.words} `, ...part.pieces.flatMap(picture))),
    );
  };

  const dismiss = () => {
    clearTimeout(announceTimer);
    announce.hidden = true;
  };
  announce.addEventListener("click", dismiss);

  /** Says clearly who has just received a patron. */
  const celebrate = (list, name) => {
    const news = list.flatMap((entry) => entry.parts.filter((p) => p.kind === "patron").map((part) => ({ entry, part })));
    if (!news.length) return;
    announce.replaceChildren(
      ...news.map(({ entry, part }) =>
        el("span", { className: "announce-line" }, ...part.pieces.flatMap(picture), entryText({ ...entry, parts: [part] }, name)),
      ),
    );
    announce.hidden = false;
    clearTimeout(announceTimer);
    announceTimer = setTimeout(dismiss, ANNOUNCE_MS);
  };

  return {
    node,

    /** `play(index)` sends a move; `fresh` are the moves not shown yet, `history` all of them. */
    async draw(data, { fresh, history, play, name, status }) {
      const table = buildTable(presentation, data.view, data);
      const added = entries(
        history.filter((e) => e.version > logged),
        previous ? [table, previous] : [table],
      );
      logged = Math.max(logged, data.version);
      for (const entry of added) lines.prepend(line(entry, name));
      log.push(...added);
      if (fresh.length) {
        scene.lock();
        drawer.open = false;
        for (const button of moves.querySelectorAll("button")) button.disabled = true;
        news.textContent = added.map((entry) => `${entryText(entry, name)}.`).join(" ");
        await scene.animate(fresh, table);
      }
      if (gone) return;
      previous = table;
      const info = { version: data.version, toMove: data.toMove, result: data.result, status, play };
      await scene.show(table, info, fresh, sinceMyTurn(log, data.seat, data.toMove === data.seat));
      if (gone) return;
      if (fresh.length) celebrate(added, name);
      heading.textContent = data.game.title;
      state.replaceChildren(`Jesteś: gracz ${data.seat + 1}. `, el("strong", {}, status));
      if (!fresh.length) news.textContent = status;
      else news.textContent += ` ${status}`;
      summary.textContent = `Co mogę zrobić (${data.options.length})`;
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
      clearTimeout(announceTimer);
      scene.destroy();
      node.remove();
    },
  };
}
