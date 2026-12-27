// The lobby at "/" and one seat at "/#s=<secret>". Game data only goes in through textContent.
import { mark, replay } from "./animate.js";
import { el, optionLabel, renderTable, tree } from "./render.js";

const POLL_MS = 700;
/** Sentences the log keeps. */
const LOG_LINES = 8;

const main = document.getElementById("main");
const errorBox = document.getElementById("error");
/** Grows on every navigation, so that late replies and old polls are dropped. */
let page = 0;
/** Undoes what the current page added outside `main`. */
let leave = () => {};

async function api(path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Błąd serwera."), { status: res.status });
  return data;
}

const fail = (error) => (errorBox.textContent = error.status ? error.message : "Brak połączenia z serwerem.");

async function lobby(current) {
  const [games, tables] = await Promise.all([api("/api/games"), api("/api/stoly")]);
  if (current !== page) return;
  main.replaceChildren(...tables.map(tableCard), ...games.map(gameCard));
}

/** A game with a rule card: one page with bots, its numbers and its rules to try. */
function tableCard(game) {
  return el(
    "section",
    {},
    el("h2", {}, game.title),
    el("p", {}, game.summary),
    el("p", {}, el("a", { href: `/stol/${encodeURIComponent(game.id)}` }, "Zagraj z botami i pozmieniaj zasady →")),
    el("p", {}, el("a", { href: `/warsztat.html#from=${encodeURIComponent(game.id)}` }, "Zmień zasady słowami")),
  );
}

function gameCard(game) {
  const { min, max } = game.players;
  const count = el("select");
  for (let n = min; n <= max; n++) count.append(el("option", { value: n }, String(n)));
  const seats = el("div");
  const links = el("div");
  const fill = () => {
    seats.replaceChildren(
      ...Array.from({ length: Number(count.value) }, (_, seat) => {
        const who = el("select", {}, el("option", { value: "human" }, "człowiek"), el("option", { value: "bot" }, "bot"));
        who.value = seat ? "bot" : "human";
        return el("label", {}, `Miejsce ${seat + 1}: `, who);
      }),
    );
  };
  count.addEventListener("change", fill);
  fill();
  const start = el("button", { type: "button" }, "Utwórz stół");
  start.addEventListener("click", async () => {
    start.disabled = true;
    errorBox.textContent = "";
    try {
      const bots = [...seats.querySelectorAll("select")].map((s) => s.value === "bot");
      const table = await api("/api/tables", { body: { game: game.id, bots } });
      links.replaceChildren(
        el("p", {}, "Każdy gracz otwiera tylko swój link. Nie pokazuj go innym."),
        el(
          "ul",
          {},
          ...table.seats.map(({ seat, token }) =>
            el("li", {}, el("a", { href: `/#s=${token}`, target: "_blank" }, `Link dla miejsca ${seat + 1}`)),
          ),
        ),
      );
    } catch (error) {
      fail(error);
    }
    start.disabled = false;
  });
  return el(
    "section",
    {},
    el("h2", {}, game.title),
    el("p", {}, game.description),
    el("label", {}, "Liczba graczy: ", count),
    seats,
    start,
    links,
  );
}

const playerName = ({ seat, bots }) => (s) => `gracz ${s + 1}${s === seat ? " (ty)" : bots[s] ? " (bot)" : ""}`;

function status(data) {
  const { seat, toMove, result } = data;
  const name = playerName(data);
  if (result) {
    const winners = result.winners.length ? `Wygrywa: ${result.winners.map(name).join(", ")}.` : "Nikt nie wygrał.";
    const scores = result.scores ? ` Punkty: ${result.scores.map((n, s) => `${name(s)} – ${n}`).join(", ")}.` : "";
    return `Koniec gry. ${winners}${scores}`;
  }
  return toMove === seat ? "Twój ruch." : `Czekamy na ruch: ${name(toMove)}.`;
}

/** The presentation file of a game, null when it has none, undefined when it could not be read now. */
async function presentationOf(id) {
  try {
    const res = await fetch(`/present/${encodeURIComponent(id)}.json`);
    if (res.ok) return await res.json();
    return res.status === 404 ? null : undefined;
  } catch {
    return undefined;
  }
}

async function table(current, token) {
  let version;
  let presentation;
  // Every move seen so far: the canvas table may be created only after the first reply.
  const history = [];
  // The canvas table: undefined until it is first needed, null when it cannot be drawn.
  let board;
  // One log for the whole visit, so that screen readers only announce the new lines.
  const lines = el("ul", { className: "log" });
  lines.setAttribute("aria-live", "polite");
  const logBox = el("section", { hidden: true }, el("h3", {}, "Co się działo"), lines);
  const log = (sentence) => {
    lines.append(el("li", {}, sentence));
    while (lines.children.length > LOG_LINES) lines.firstChild.remove();
    logBox.hidden = false;
  };

  // Redraws wait for each other: one may still be replaying the moves before the next.
  let queue = Promise.resolve();
  const show = (data) => {
    const run = queue.then(() => draw(data));
    queue = run.catch(() => undefined);
    return run;
  };

  const closeBoard = () => {
    board?.destroy();
    board = null;
    document.body.classList.remove("at-table");
  };

  /** Draws the canvas table; false when the page has to show the HTML one instead. */
  const drawBoard = async (style, data, fresh) => {
    try {
      if (!board) {
        const { createBoard } = await import("./table/view.js");
        const made = await createBoard(style);
        if (current !== page) {
          made.destroy();
          return true;
        }
        board = made;
        leave = closeBoard;
        document.body.classList.add("at-table");
        main.replaceChildren();
      }
      await board.draw(data, {
        fresh,
        history,
        name: playerName(data),
        status: status(data),
        play: async (index) => {
          errorBox.textContent = "";
          try {
            await show(await api("/api/seat/move", { token, body: { version: data.version, index } }));
          } catch (error) {
            fail(error);
            version = undefined; // the next poll redraws everything
          }
        },
      });
      return true;
    } catch (error) {
      console.error(error);
      if (current === page) closeBoard();
      return false;
    }
  };

  const draw = async (data) => {
    presentation ??= presentationOf(data.game.id);
    const style = await presentation;
    if (style === undefined) presentation = undefined; // the next redraw tries again
    // A poll and a move may both bring the same state. Drawing it again would unlock the
    // table while the next move is still on its way.
    if (current !== page || (version !== undefined && data.version <= version)) return;
    const fresh = version === undefined ? [] : data.events.filter((e) => e.version > version);
    version = data.version;
    for (const move of data.events) if (move.version > (history.at(-1)?.version ?? 0)) history.push(move);
    if (style && board !== null && (await drawBoard(style, data, fresh))) return;
    let busy = false;
    const play = async (index) => {
      if (busy) return;
      busy = true;
      for (const b of main.querySelectorAll("button")) b.disabled = true;
      errorBox.textContent = "";
      try {
        await show(await api("/api/seat/move", { token, body: { version: data.version, index } }));
      } catch (error) {
        fail(error);
        version = undefined; // the next poll redraws everything
      }
    };
    const moveButton = (index) => {
      const button = el("button", { type: "button" }, optionLabel(data.options[index], index));
      button.addEventListener("click", () => play(index));
      return button;
    };
    // Offers the choice when a click may mean several moves.
    const picker = el("div", { className: "picker options", hidden: true });
    const pick = (indexes) => {
      if (indexes.length === 1) return play(indexes[0]);
      const cancel = el("button", { type: "button", className: "cancel" }, "Anuluj");
      cancel.addEventListener("click", () => (picker.hidden = true));
      picker.replaceChildren(el("p", {}, "Wybierz ruch:"), ...indexes.map(moveButton), cancel);
      picker.hidden = false;
    };
    let drawn = null;
    if (style) {
      try {
        drawn = renderTable(style, data.view, { seat: data.seat, bots: data.bots, options: data.options, pick });
      } catch (error) {
        console.error(error); // the list below still shows the game
      }
    }
    const moves = el("div", { className: "options" }, ...data.options.map((_, index) => moveButton(index)));
    // The list starts folded only when every move can be made on the table itself.
    const allMoves =
      drawn && data.options.length
        ? el(
            "details",
            { open: drawn.reached.size < data.options.length },
            el("summary", {}, `Wszystkie ruchy (${data.options.length})`),
            moves,
          )
        : moves;
    if (fresh.length) {
      // The old table stays, locked, while the moves play on it.
      for (const b of main.querySelectorAll("button")) b.disabled = true;
      const old = main.querySelector(".picker");
      if (old) old.hidden = true;
      // A long move list would push the table, and the flights, off a phone screen.
      const list = main.querySelector("details");
      if (list) list.open = false;
      if (!logBox.isConnected) main.querySelector("h2")?.after(logBox);
      await replay(fresh, {
        stage: main,
        next: drawn?.node,
        symbols: style?.symbols,
        name: playerName(data),
        log,
        alive: () => current === page,
      });
      if (current !== page) return;
      if (drawn) mark(drawn.node, fresh.at(-1).events);
    }
    main.replaceChildren(
      el("h2", {}, data.game.title),
      el("p", {}, `Jesteś: gracz ${data.seat + 1}.`),
      el("p", {}, el("strong", {}, status(data))),
      logBox,
      allMoves,
      drawn?.node ?? el("section", {}, el("h3", {}, "Co widzisz"), tree(data.view)),
      picker,
    );
  };

  const poll = async () => {
    if (current !== page) return;
    try {
      // The first request asks for every move so far, for the log.
      const data = await api(`/api/seat?since=${version ?? -1}`, { token });
      if (data) await show(data);
    } catch (error) {
      if (current !== page) return;
      fail(error);
      if (error.status === 404) {
        leave();
        return main.replaceChildren();
      }
    }
    setTimeout(poll, POLL_MS);
  };
  await poll();
}

function route() {
  const current = ++page;
  errorBox.textContent = "";
  leave();
  leave = () => {};
  main.replaceChildren("Wczytywanie…");
  const token = new URLSearchParams(location.hash.slice(1)).get("s");
  (token ? table(current, token) : lobby(current)).catch(fail);
}

window.addEventListener("hashchange", route);
route();
