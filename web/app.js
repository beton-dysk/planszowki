// The lobby at "/" and one seat at "/#s=<secret>". Game data only goes in through textContent.
const POLL_MS = 2000;

/** Polish names of the fields that game views use; other keys are shown as they are. */
const WORDS = {
  accepted: "przyjęli", bank: "bank", bonus: "zniżka", cards: "karty", cost: "koszt", deckSizes: "talie",
  give: "oddaje", goods: "towary", hand: "twoja ręka", hands: "ręce", known: "wiadomo o graczach",
  market: "rynek", names: "nazwy", need: "wymaga", offer: "oferta", patrons: "mecenasi", pick: "twój wybór",
  picked: "wybrali", players: "gracze", points: "punkty", reserved: "rezerwa", score: "wynik",
  seen: "widziane ręce", taken: "zebrane", tier: "poziom", tokens: "żetony", want: "chce",
};

const main = document.getElementById("main");
const errorBox = document.getElementById("error");
/** Grows on every navigation, so that late replies and old polls are dropped. */
let page = 0;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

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
  const games = await api("/api/games");
  if (current !== page) return;
  main.replaceChildren(...games.map(gameCard));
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

/** A plain tree of any JSON value. */
function tree(value) {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "tak" : "nie";
  if (typeof value !== "object") return String(value);
  const entries = Object.entries(value);
  if (!entries.length) return "—";
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) return value.map(tree).join(", ");
    return el("ol", {}, ...value.map((v) => el("li", {}, tree(v))));
  }
  return el("ul", {}, ...entries.map(([key, v]) => el("li", {}, `${WORDS[key] ?? key}: `, tree(v))));
}

function status({ seat, toMove, result, bots }) {
  const name = (s) => `gracz ${s + 1}${s === seat ? " (ty)" : bots[s] ? " (bot)" : ""}`;
  if (result) {
    const winners = result.winners.length ? `Wygrywa: ${result.winners.map(name).join(", ")}.` : "Nikt nie wygrał.";
    const scores = result.scores ? ` Punkty: ${result.scores.map((n, s) => `${name(s)} – ${n}`).join(", ")}.` : "";
    return `Koniec gry. ${winners}${scores}`;
  }
  return toMove === seat ? "Twój ruch." : `Czekamy na ruch: ${name(toMove)}.`;
}

async function table(current, token) {
  let version;
  const show = (data) => {
    if (current !== page || (version !== undefined && data.version < version)) return;
    version = data.version;
    const buttons = data.options.map((option, index) => {
      const button = el("button", { type: "button" }, option?.label ?? JSON.stringify(option));
      button.addEventListener("click", async () => {
        for (const b of buttons) b.disabled = true;
        errorBox.textContent = "";
        try {
          show(await api("/api/seat/move", { token, body: { version: data.version, index } }));
        } catch (error) {
          fail(error);
          version = undefined; // the next poll redraws everything
        }
      });
      return button;
    });
    main.replaceChildren(
      el("h2", {}, data.game.title),
      el("p", {}, `Jesteś: gracz ${data.seat + 1}.`),
      el("p", {}, el("strong", {}, status(data))),
      el("div", { className: "options" }, ...buttons),
      el("section", {}, el("h3", {}, "Co widzisz"), tree(data.view)),
    );
  };

  const poll = async () => {
    if (current !== page) return;
    try {
      const data = await api(`/api/seat${version === undefined ? "" : `?since=${version}`}`, { token });
      if (data) show(data);
    } catch (error) {
      if (current !== page) return;
      fail(error);
      if (error.status === 404) return main.replaceChildren();
    }
    setTimeout(poll, POLL_MS);
  };
  await poll();
}

function route() {
  const current = ++page;
  errorBox.textContent = "";
  main.replaceChildren("Wczytywanie…");
  const token = new URLSearchParams(location.hash.slice(1)).get("s");
  (token ? table(current, token) : lobby(current)).catch(fail);
}

window.addEventListener("hashchange", route);
route();
