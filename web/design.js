// The design page: the saved designs at "/design.html", one design at "#d=<id>".
// Model text only goes in through textContent (el() appends strings as text nodes).
const POLL_MS = 2000;
const PASSWORD_KEY = "planszowki.password";

const FIELDS = {
  title: "Tytuł", summary: "O grze", players: "Liczba graczy", components: "Elementy", setup: "Przygotowanie",
  turn: "Przebieg tury", actions: "Akcje", end: "Koniec gry", scoring: "Punktacja", tieBreak: "Remis",
  hidden: "Ukryte informacje", edgeCases: "Sytuacje nietypowe",
};
const SOURCES = { user: "od Ciebie", suggested: "propozycja", assumed: "założenie", empty: "brak" };
const KINDS = { questions: "czeka na odpowiedzi", scenarios: "czeka na ocenę scenariuszy", done: "gotowy" };
const STAGES = {
  write: "Pisanie zasad", types: "Sprawdzenie typów", games: "Losowe partie", tests: "Pisanie testów",
  scenarios: "Scenariusze", bot: "Partie próbne", repair: "Naprawa", rewrite: "Pisanie od nowa",
};
const STATES = { start: "trwa…", ok: "✓ gotowe", failed: "✗ nieudane" };

const main = document.getElementById("main");
const errorBox = document.getElementById("error");
let password = sessionStorage.getItem(PASSWORD_KEY) ?? "";
/** Grows on every navigation, so that late replies and old polls are dropped. */
let page = 0;
/** What the user has typed for the current step; kept when a model step fails. */
let draft = { key: "", values: {} };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function request(url, { method, body, auth = true } = {}) {
  const headers = auth ? { authorization: `Bearer ${password}` } : {};
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(url, {
    method: method ?? (body ? "POST" : "GET"),
    headers,
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Błąd serwera."), { status: res.status });
  return data;
}

const api = (path, options) => request(`/api/designs${path}`, options);
const generated = (path, options) => request(`/api/generated${path}`, options);

function fail(error) {
  if (error.status === 401) login();
  errorBox.textContent = error.status ? error.message : "Brak połączenia z serwerem.";
}

/** A button that stays disabled while its action runs. */
function button(text, action, props = {}) {
  const node = el("button", { type: "button", ...props }, text);
  node.addEventListener("click", async () => {
    node.disabled = true;
    errorBox.textContent = "";
    try {
      await action();
    } catch (error) {
      fail(error);
    }
    node.disabled = false;
  });
  return node;
}

function forget() {
  password = "";
  sessionStorage.removeItem(PASSWORD_KEY);
  draft = { key: "", values: {} };
}

function login() {
  ++page;
  forget();
  const input = el("input", { type: "password", autocomplete: "current-password", required: true });
  const form = el("form", {}, el("label", {}, "Hasło", input), el("button", { type: "submit" }, "Wejdź"));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.textContent = "";
    // A header carries no other characters.
    if (!/^[\x20-\x7e]+$/.test(input.value)) return (errorBox.textContent = "Błędne hasło.");
    password = input.value;
    try {
      await api("/providers");
      sessionStorage.setItem(PASSWORD_KEY, password);
      route();
    } catch (error) {
      password = "";
      errorBox.textContent = error.status ? error.message : "Brak połączenia z serwerem.";
    }
  });
  main.replaceChildren(el("h2", {}, "Projektowanie gry"), form);
  input.focus();
}

function providerSelect(providers, selected) {
  const select = el(
    "select",
    {},
    ...providers.map((p) =>
      el("option", { value: p.name, disabled: !p.available }, `${p.name} (${p.model})${p.available ? "" : " – niedostępny"}`),
    ),
  );
  select.value = selected ?? providers.find((p) => p.available)?.name ?? "";
  return select;
}

const tokens = ({ calls, inputTokens, cachedInputTokens, outputTokens }) =>
  `Wywołania modelu: ${calls}. Tokeny: wejście ${inputTokens} (z pamięci podręcznej ${cachedInputTokens}), wyjście ${outputTokens}.`;

async function list(current) {
  const [{ providers }, { designs }] = await Promise.all([api("/providers"), api("")]);
  if (current !== page) return;
  const select = providerSelect(providers);
  const create = button("Nowy projekt", async () => {
    const design = await api("", { body: select.value ? { provider: select.value } : {} });
    location.hash = `d=${design.id}`;
  });
  const items = designs.map((d) =>
    el(
      "section",
      {},
      el("h3", {}, el("a", { href: `#d=${d.id}` }, d.title ?? "Bez tytułu")),
      el("p", {}, `${d.busy ? "model pracuje" : (KINDS[d.kind] ?? "bez opisu")}, ${new Date(d.updatedAt).toLocaleString("pl")}`),
      el("p", {}, tokens(d.tokens)),
      button("Usuń", async () => {
        if (!confirm(`Usunąć projekt „${d.title ?? "Bez tytułu"}”?`)) return;
        await api(`/${d.id}`, { method: "DELETE" });
        route();
      }),
    ),
  );
  main.replaceChildren(
    el("h2", {}, "Projektowanie gry"),
    el("label", {}, "Dostawca modelu: ", select),
    create,
    ...(items.length ? items : [el("p", {}, "Nie ma jeszcze zapisanych projektów.")]),
    button("Wyloguj", async () => login()),
  );
}

/** A text input or textarea whose content is kept in the draft. */
function field(tag, name, props = {}) {
  const node = el(tag, { ...props, value: draft.values[name] ?? props.value ?? "" });
  node.addEventListener("input", () => (draft.values[name] = node.value));
  return node;
}

function radio(name, value, text) {
  const node = el("input", { type: "radio", name, value, checked: draft.values[name] === value });
  node.addEventListener("change", () => (draft.values[name] = value));
  return el("label", { className: "option" }, node, el("span", {}, text));
}

const STRENGTH = ["obojętne", "szczypta", "szczypta", "trochę", "trochę", "ważne", "ważne", "ważne", "rdzeń gry", "rdzeń gry", "rdzeń gry"];

/** A select whose choice is kept in the draft. */
function choice(name, options) {
  const node = el(
    "select",
    {},
    el("option", { value: "" }, "obojętne"),
    ...Object.entries(options).map(([value, text]) => el("option", { value }, text)),
  );
  node.value = draft.values[name] ?? "";
  node.addEventListener("change", () => (draft.values[name] = node.value));
  return node;
}

/** The sliders: what the user wants in the game. Returns the elements and a reader. */
function orderForm({ features, relations, lengths, maxWorld }) {
  const warning = el("p", { className: "failure", role: "status" });
  const check = () => {
    const cores = features.filter((f) => f.group === "mechanics" && Number(draft.values[`f-${f.id}`]) >= 8).length;
    warning.textContent = cores > 2 ? "Rdzeń gry to najwyżej dwie mechaniki. Przy większej liczbie gra zwykle się rozmywa." : "";
  };
  const slider = (feature) => {
    const node = field("input", `f-${feature.id}`, { type: "range", min: "0", max: "10", step: "1", value: "0" });
    const word = el("span", { className: "strength" }, STRENGTH[node.value]);
    node.addEventListener("input", () => {
      word.textContent = STRENGTH[node.value];
      check();
    });
    return el("label", { className: "slider" }, el("span", {}, feature.name), word, node);
  };
  const group = (name) => features.filter((f) => f.group === name).map(slider);
  const relation = choice("relation", relations);
  const length = choice("length", lengths);
  const world = field("input", "world", { type: "text", maxLength: maxWorld, placeholder: "np. stacja badawcza na Europie" });
  const nodes = [
    el("label", {}, "Kto z kim gra: ", relation),
    el("label", {}, "Długość partii: ", length),
    el("label", {}, "Świat gry (nazwy i kolory)", world),
    el("h3", {}, "Mechaniki"),
    ...group("mechanics"),
    warning,
    el("details", {}, el("summary", {}, "Więcej suwaków"), ...group("luck"), ...group("shape")),
  ];
  check();
  const read = () => ({
    relation: relation.value,
    length: length.value,
    world: world.value,
    features: Object.fromEntries(
      features.map((f) => [f.id, Number(draft.values[`f-${f.id}`] ?? 0) / 10]).filter(([, weight]) => weight > 0),
    ),
  });
  return { nodes, read };
}

function descriptionForm(design, send, options) {
  const text = field("textarea", "description", { rows: 6, maxLength: 8000, value: design.description ?? "" });
  const order = orderForm(options);
  return el(
    "section",
    {},
    el("h2", {}, "Jaka ma być gra"),
    ...order.nodes,
    el("label", {}, "Opis własnymi słowami: mechaniki, zasady, pomysły. Przy ustawionych suwakach może być pusty.", text),
    button("Stwórz projekt gry", async () => {
      const brief = order.read();
      const ordered = brief.relation || brief.length || brief.world.trim() || Object.keys(brief.features).length;
      if (!text.value.trim() && !ordered) return (errorBox.textContent = "Napisz opis albo ustaw suwaki.");
      await send("description", { description: text.value, brief });
    }),
  );
}

/** What was ordered, and the known games it resembles. */
function orderView({ brief }, options) {
  if (!brief) return [];
  const names = Object.fromEntries(options.features.map((f) => [f.id, f.name]));
  const wanted = Object.entries(brief.features)
    .sort((a, b) => b[1] - a[1])
    .map(([id, weight]) => `${names[id] ?? id}: ${STRENGTH[Math.round(weight * 10)]}`);
  const lines = [
    brief.relation && `Gracze: ${options.relations[brief.relation]}`,
    brief.length && `Długość: ${options.lengths[brief.length]}`,
    brief.world && `Świat: ${brief.world}`,
    ...wanted,
    brief.similar?.length && `Podobne znane gry: ${brief.similar.map((g) => g.name).join(", ")}`,
  ].filter(Boolean);
  return [el("section", {}, el("h2", {}, "Zamówienie"), bullets(lines))];
}

function questionsForm({ questions }, send) {
  const blocks = questions.map((q, i) =>
    el(
      "fieldset",
      {},
      el("legend", {}, `${FIELDS[q.field] ?? q.field}`),
      el("p", {}, q.text),
      ...q.options.map((option) => radio(`q${i}`, option, option === q.default ? `${option} (domyślnie)` : option)),
      el("label", {}, "Własna odpowiedź", field("input", `own${i}`, { type: "text", maxLength: 1000 })),
    ),
  );
  return el(
    "section",
    {},
    el("h2", {}, "Pytania"),
    el("p", {}, "Wybierz odpowiedź albo wpisz własną (ma pierwszeństwo). Puste pytanie oznacza odpowiedź domyślną."),
    ...blocks,
    button("Wyślij odpowiedzi", () =>
      send("answers", {
        answers: questions.map((_, i) => draft.values[`own${i}`]?.trim() || draft.values[`q${i}`] || ""),
      }),
    ),
  );
}

const story = (s) => [el("p", {}, `Sytuacja: ${s.given}`), el("p", {}, `Ruch: ${s.when}`), el("p", {}, `Skutek: ${s.then}`)];

function scenariosForm({ scenarios }, send) {
  const blocks = scenarios.map((s) =>
    el(
      "fieldset",
      {},
      el("legend", {}, s.name),
      ...story(s),
      radio(`v-${s.id}`, "ok", "Zgadza się"),
      radio(`v-${s.id}`, "wrong", "Poprawiam"),
      el("label", {}, "Co jest nie tak?", field("textarea", `c-${s.id}`, { rows: 3, maxLength: 1000 })),
    ),
  );
  // A correction counts even without picking "Poprawiam".
  const verdicts = () =>
    scenarios.flatMap(({ id }) => {
      const choice = draft.values[`v-${id}`];
      const correction = draft.values[`c-${id}`]?.trim();
      if (choice === "ok") return [{ id }];
      return correction ? [{ id, correction }] : [];
    });
  return el(
    "section",
    {},
    el("h2", {}, "Scenariusze"),
    el("p", {}, "Czy tak ma działać gra? Potwierdź sytuację albo napisz poprawkę."),
    ...blocks,
    button("Wyślij ocenę", async () => {
      const given = verdicts();
      if (!given.length) return (errorBox.textContent = "Oceń przynajmniej jeden scenariusz.");
      await send("scenarios", { verdicts: given });
    }),
  );
}

const badge = (source) => el("span", { className: "source" }, SOURCES[source] ?? source);
const bullets = (items, tag = "ul") => el(tag, {}, ...items.map((item) => el("li", {}, item)));

function fieldValue(name, value) {
  if (value === null) return el("p", {}, "—");
  if (name === "players") return el("p", {}, value.min === value.max ? `${value.min}` : `${value.min}–${value.max}`);
  if (typeof value === "string") return el("p", {}, value);
  if (!value.length) return el("p", {}, "Brak.");
  if (name === "components") return bullets(value.map((c) => (c.details ? `${c.name}: ${c.details}` : c.name)));
  if (name === "actions") return bullets(value.map((a) => `${a.name}: ${a.rules}`));
  if (name === "edgeCases") return bullets(value.map((e) => `${e.situation}: ${e.ruling}`));
  return bullets(value, "ol");
}

function cardView({ fields, scenarios }) {
  return el(
    "section",
    {},
    el("h2", {}, "Karta gry"),
    ...Object.entries(FIELDS).flatMap(([name, label]) => [
      el("h3", {}, `${label} `, badge(fields[name].source)),
      fieldValue(name, fields[name].value),
    ]),
    ...(scenarios.length ? [el("h3", {}, "Scenariusze")] : []),
    ...scenarios.map((s) =>
      el(
        "div",
        {},
        el("p", {}, el("strong", {}, s.name), " ", badge(s.source), s.confirmed ? " ✓ potwierdzony" : " (niepotwierdzony)"),
        ...story(s),
      ),
    ),
  );
}

/** The latest state of every step, oldest first. */
function progressList(progress) {
  const steps = new Map(progress.map((p) => [`${p.attempt}:${p.stage}`, p]));
  return el(
    "ul",
    {},
    ...[...steps.values()].map((p) =>
      el(
        "li",
        {},
        `Wersja ${p.attempt}, ${STAGES[p.stage] ?? p.stage}: ${STATES[p.status] ?? p.status}`,
        ...(p.status === "failed" && p.message ? [el("p", { className: "detail" }, p.message)] : []),
      ),
    ),
  );
}

/** Publishing puts the game in the public lobby; then this browser gets the first seat and bots the rest. */
function playControls(game) {
  const link = el("p", {});
  const label = () => (game.published ? "Zagraj z botami" : "Opublikuj i zagraj z botami");
  const play = button(label(), async () => {
    if (!game.published) {
      game = await generated(`/${game.id}/publish`, { method: "POST" });
      play.textContent = label();
    }
    const bots = Array.from({ length: game.meta.players.min }, (_, seat) => seat > 0);
    const table = await request("/api/tables", { body: { game: `g-${game.id}`, bots }, auth: false });
    link.replaceChildren(el("a", { href: `/#s=${table.seats[0].token}` }, "Otwórz stół i graj →"));
  });
  const note = game.published ? "Gra jest na liście gier." : "Publikacja dodaje grę do publicznej listy gier.";
  return [el("p", {}, note), play, link];
}

/** The generated game of a finished design: the button, then progress and the result. */
function gameSection(current, designId) {
  const box = el("section", {}, el("p", {}, "Wczytywanie…"));
  const gone = () => current !== page || !box.isConnected;

  const start = async () => show(await generated("", { body: { design: designId } }));

  const show = (game) => {
    if (gone()) return;
    const title = el("h2", {}, "Gra");
    if (!game) {
      return box.replaceChildren(
        title,
        el("p", {}, "Model napisze kod gry i sprawdzi go testami. To trwa kilka minut."),
        button("Wygeneruj grę", start),
      );
    }
    const { inputTokens, outputTokens } = game.tokens;
    const remove = button("Usuń tę grę", async () => {
      if (!confirm("Usunąć tę wygenerowaną grę?")) return;
      await generated(`/${game.id}`, { method: "DELETE" });
      await load();
    });
    let result;
    if (game.status === "generating") {
      result = [el("p", { role: "status" }, "Generowanie trwa. Możesz zamknąć stronę i wrócić później.")];
    } else if (game.status === "passed") {
      result = [el("p", { role: "status" }, el("strong", {}, "Gra przeszła testy.")), ...playControls(game), remove];
    } else {
      result = [el("p", { role: "status", className: "failure" }, game.reason), button("Spróbuj ponownie", start), remove];
    }
    box.replaceChildren(
      title,
      ...result,
      el("p", {}, `Razem tokenów: ${inputTokens + outputTokens}. ${tokens(game.tokens)}`),
      progressList(game.progress),
    );
    if (game.status === "generating") setTimeout(() => poll(game.id), POLL_MS);
  };

  const poll = async (id) => {
    if (gone()) return;
    try {
      const game = await generated(`/${id}`);
      errorBox.textContent = "";
      show(game);
    } catch (error) {
      if (gone()) return;
      fail(error);
      if (current === page && !(error.status < 500)) setTimeout(() => poll(id), POLL_MS);
    }
  };

  /** Shows the newest game of this design. */
  const load = async () => {
    const { games } = await generated("");
    const latest = games.find((g) => g.designId === designId);
    show(latest ? await generated(`/${latest.id}`) : null);
  };

  load().catch((error) => {
    if (gone()) return;
    fail(error);
    box.replaceChildren(button("Wczytaj grę ponownie", load));
  });
  return box;
}

async function designPage(current, id) {
  const [{ providers }, options] = await Promise.all([api("/providers"), api("/features")]);

  const show = (design) => {
    if (current !== page) return;
    const { step, busy } = design;
    const key = `${id}:${JSON.stringify(step)}`;
    if (draft.key !== key) draft = { key, values: {} };
    errorBox.textContent = design.error ?? "";
    const send = async (action, body) => show(await api(`/${id}/${action}`, { body }));
    const select = providerSelect(providers, design.provider);
    select.disabled = busy;
    select.addEventListener("change", async () => {
      try {
        show(await api(`/${id}/provider`, { body: { provider: select.value } }));
      } catch (error) {
        fail(error);
        select.value = design.provider;
      }
    });

    let action;
    if (busy) action = el("p", { role: "status" }, "Model pracuje… To może potrwać kilka minut.");
    else if (!step) action = descriptionForm(design, send, options);
    else if (step.kind === "questions") action = questionsForm(step, send);
    else if (step.kind === "scenarios") action = scenariosForm(step, send);
    else action = el("p", { role: "status" }, el("strong", {}, "Gotowe: karta gry jest kompletna."));

    main.replaceChildren(
      el("p", {}, el("a", { href: "#" }, "← Wszystkie projekty")),
      el("label", {}, "Dostawca modelu: ", select),
      el("p", {}, tokens(design.tokens)),
      action,
      ...(step ? orderView(step.card, options) : []),
      ...(step?.kind === "done" ? [gameSection(current, design.id)] : []),
      ...(step ? [cardView(step.card)] : []),
    );
    if (busy) setTimeout(poll, POLL_MS);
  };

  const poll = async () => {
    if (current !== page) return;
    try {
      show(await api(`/${id}`));
    } catch (error) {
      if (current !== page) return;
      fail(error);
      // No answer or a server error may pass; anything else will not.
      if (current === page && !(error.status < 500)) setTimeout(poll, POLL_MS);
    }
  };

  show(await api(`/${id}`));
}

function route() {
  const current = ++page;
  errorBox.textContent = "";
  if (!password) return login();
  main.replaceChildren("Wczytywanie…");
  const id = new URLSearchParams(location.hash.slice(1)).get("d");
  (id ? designPage(current, encodeURIComponent(id)) : list(current)).catch((error) => {
    if (current !== page) return;
    main.replaceChildren(el("p", {}, el("a", { href: "#" }, "← Wszystkie projekty")));
    fail(error);
  });
}

window.addEventListener("hashchange", route);
route();
