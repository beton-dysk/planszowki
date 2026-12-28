// The workshop: sliders -> rule card -> (corrections in words) -> engine -> table.
// Model text only goes in through textContent.
const POLL_MS = 3000;
const PASSWORD_KEY = "planszowki.password";
const STRENGTH = ["obojętne", "szczypta", "szczypta", "trochę", "trochę", "ważne", "ważne", "ważne", "rdzeń gry", "rdzeń gry", "rdzeń gry"];
const KINDS = { umowa: "działanie silnika", ruchy: "dozwolone ruchy", skutek: "skutki ruchów", punktacja: "punktacja", koniec: "koniec gry", wiedza: "kto co widzi" };

const main = document.getElementById("main");
const errorBox = document.getElementById("error");
let password = sessionStorage.getItem(PASSWORD_KEY) ?? "";
/** Grows on every navigation, so that late replies and old polls are dropped. */
let page = 0;
/** The correction being typed, per game. */
const drafts = new Map();

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function request(path, { method, body } = {}) {
  const headers = { authorization: `Bearer ${password}` };
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(path, { method: method ?? (body ? "POST" : "GET"), headers, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Błąd serwera."), { status: res.status });
  return data;
}

const api = (path, options) => request(`/api/warsztat${path}`, options);

function fail(error) {
  if (error.status === 401) login();
  errorBox.textContent = error.status ? error.message : "Brak połączenia z serwerem.";
}

function button(text, action) {
  const node = el("button", { type: "button" }, text);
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

function login() {
  ++page;
  password = "";
  sessionStorage.removeItem(PASSWORD_KEY);
  const input = el("input", { type: "password", autocomplete: "current-password", required: true });
  const form = el("form", {}, el("label", {}, "Hasło", input), el("button", { type: "submit" }, "Wejdź"));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!/^[\x20-\x7e]+$/.test(input.value)) return (errorBox.textContent = "Błędne hasło.");
    password = input.value;
    try {
      await api("");
      sessionStorage.setItem(PASSWORD_KEY, password);
      errorBox.textContent = "";
      route();
    } catch (error) {
      password = "";
      errorBox.textContent = error.status ? error.message : "Brak połączenia z serwerem.";
    }
  });
  main.replaceChildren(el("h2", {}, "Warsztat"), form);
  input.focus();
}

function orderForm({ features, relations, lengths, maxWorld }) {
  const select = (options) =>
    el("select", {}, el("option", { value: "" }, "obojętne"), ...Object.entries(options).map(([value, text]) => el("option", { value }, text)));
  const sliders = new Map();
  const slider = (feature) => {
    const node = el("input", { type: "range", min: "0", max: "10", step: "1", value: "0" });
    const word = el("span", { className: "strength" }, STRENGTH[0]);
    node.addEventListener("input", () => (word.textContent = STRENGTH[node.value]));
    sliders.set(feature.id, node);
    return el("label", { className: "slider" }, el("span", {}, feature.name), word, node);
  };
  const group = (name) => features.filter((f) => f.group === name).map(slider);
  const relation = select(relations);
  const length = select(lengths);
  const world = el("input", { type: "text", maxLength: maxWorld, placeholder: "np. stacja badawcza na Europie" });
  const text = el("textarea", { rows: 5, maxLength: 8000 });
  const nodes = [
    el("label", {}, "Kto z kim gra: ", relation),
    el("label", {}, "Długość partii: ", length),
    el("label", {}, "Świat gry", world),
    el("h3", {}, "Mechaniki"),
    ...group("mechanics"),
    el("details", {}, el("summary", {}, "Więcej suwaków"), ...group("luck"), ...group("shape")),
    el("label", {}, "Opis własnymi słowami (może być pusty)", text),
  ];
  const read = () => ({
    description: text.value,
    brief: {
      relation: relation.value,
      length: length.value,
      world: world.value,
      features: Object.fromEntries([...sliders].map(([id, node]) => [id, Number(node.value) / 10]).filter(([, w]) => w > 0)),
    },
  });
  return { nodes, read };
}

/** The sections of a rule card by heading, and the text before the first one. */
function sections(card) {
  const [head, ...rest] = card.replace(/<!--[\s\S]*?-->/g, "").split("\n## ");
  const [title, ...intro] = head.split("\n");
  return { title: title.replace(/^#\s*/, ""), intro: intro.join("\n").trim(), ...Object.fromEntries(rest.map((part) => [part.split("\n")[0].trim(), part.slice(part.indexOf("\n") + 1)])) };
}

/** `- from -> to: what happens` lines of the card, drawn as boxes and arrows. */
function diagram(text) {
  const edges = [...text.matchAll(/^- *(.+?) *(?:->|→) *([^:]+?) *: *(.+)$/gm)].map((m) => ({ from: m[1].replace(/`/g, ""), to: m[2].replace(/`/g, ""), label: m[3].replace(/`/g, "") }));
  if (!edges.length) return null;
  const names = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  // A box goes one row below the lowest box that feeds it. The arrows that close a loop,
  // found by walking from the sources, do not count.
  const seen = new Map();
  const loops = new Set();
  const walk = (n) => {
    seen.set(n, "open");
    for (const e of edges.filter((x) => x.from === n)) {
      if (seen.get(e.to) === "open") loops.add(e);
      else if (!seen.has(e.to)) walk(e.to);
    }
    seen.set(n, "done");
  };
  const sources = names.filter((n) => !edges.some((e) => e.to === n));
  for (const n of [...sources, ...names]) if (!seen.has(n)) walk(n);
  const down = edges.filter((e) => !loops.has(e));
  const depth = new Map(names.map((n) => [n, 0]));
  for (let pass = 0; pass < names.length; pass++) {
    for (const e of down) depth.set(e.to, Math.max(depth.get(e.to), depth.get(e.from) + 1));
  }
  // A source sits just above what it feeds, not at the very top.
  for (const n of sources) depth.set(n, Math.max(0, Math.min(...down.filter((e) => e.from === n).map((e) => depth.get(e.to))) - 1) || 0);
  const rows = [];
  for (const n of names) (rows[depth.get(n)] ??= []).push(n);
  const filled = rows.filter(Boolean);
  const W = 640, BOX = 150, ROW = 120;
  const at = new Map();
  filled.forEach((row, r) => row.forEach((n, i) => at.set(n, { x: ((i + 0.5) * W) / row.length + (row.length === 1 && r % 2 ? 60 : 0), y: 30 + r * ROW })));
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attributes, text) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
    if (text) node.textContent = text;
    return node;
  };
  const svg = make("svg", { viewBox: `0 -30 ${W} ${60 + (filled.length - 1) * ROW + 30}`, width: "100%", role: "img", "aria-label": "Co napędza co w grze" });
  const marker = make("marker", { id: "grot", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" });
  marker.append(make("path", { d: "M0 0L10 5L0 10z", fill: "currentColor" }));
  svg.append(marker);
  const labels = [];
  edges.forEach((e, i) => {
    const a = at.get(e.from), b = at.get(e.to);
    const up = b.y <= a.y;
    // Arrows that go back up, or pass a row, bend to the side so as not to run through boxes.
    const far = up || b.y - a.y > ROW;
    const bend = far ? (a.x + b.x <= W ? -110 : 110) : i % 2 ? 18 : -18;
    const start = { x: a.x, y: a.y + (up ? -18 : 18) }, end = { x: b.x, y: b.y + (b.y === a.y ? -18 : up ? 18 : -18) };
    const mid = { x: (start.x + end.x) / 2 + bend, y: (start.y + end.y) / 2 - (b.y === a.y ? 40 : 0) };
    svg.append(make("path", { d: `M${start.x} ${start.y} Q${mid.x} ${mid.y} ${end.x} ${end.y}`, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "marker-end": "url(#grot)" }));
    labels.push({ x: Math.min(W - 70, Math.max(70, (start.x + end.x) / 2 + bend / 2)), y: (start.y + end.y) / 2 - (b.y === a.y ? 22 : 0), text: e.label });
  });
  labels.sort((p, q) => p.y - q.y);
  // Labels that would cover each other are pushed apart.
  for (let i = 1; i < labels.length; i++) {
    for (let k = 0; k < i; k++) if (Math.abs(labels[i].x - labels[k].x) < 130 && Math.abs(labels[i].y - labels[k].y) < 17) labels[i].y = labels[k].y + 17;
  }
  for (const [n, p] of at) {
    svg.append(make("rect", { x: p.x - BOX / 2, y: p.y - 18, width: BOX, height: 36, rx: 9, class: "node" }));
    svg.append(make("text", { x: p.x, y: p.y + 5, "text-anchor": "middle", "font-size": "15", "font-weight": "700", fill: "currentColor" }, n));
  }
  // Last, so that no box covers what an arrow says.
  for (const l of labels) svg.append(make("text", { x: l.x, y: l.y + 4, "text-anchor": "middle", "font-size": "13", class: "edge" }, l.text));
  return svg;
}

/** The card as a person reads it: the short version, the picture, then the rules. */
function cardView(card) {
  const part = sections(card);
  const numbers = Object.fromEntries([...(part.Liczby ?? "").matchAll(/^\| `([a-z0-9_]+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2].trim()]));
  // Names of numbers become their values; rule ids and markup go away.
  const plain = (text) => text.replace(/^### `[a-z0-9_]+` (.+?)(?: \([^)]*\))?$/gm, "### $1").replace(/`([a-z0-9_]+)`/g, (all, key) => numbers[key] ?? key).replace(/`/g, "");
  const block = (name, title) => (part[name] ? [el("h3", {}, title), markdown(plain(part[name]))] : []);
  const picture = part.Schemat ? diagram(part.Schemat) : null;
  const sides = [...(part.Strony ?? "").matchAll(/^\|(.+)\|$/gm)].map((m) => m[1].split("|").map((c) => c.trim())).filter((c) => /^[a-z]/.test(c[0]));
  return el(
    "section",
    {},
    el("h2", {}, part.title),
    markdown(plain(part.intro)),
    ...block("W skrócie", "W skrócie"),
    ...(picture ? [el("h3", {}, "Co napędza co"), picture] : []),
    ...(sides.length ? [el("h3", {}, "Kto z kim"), el("ul", {}, ...sides.map((c) => el("li", {}, `${plain(c[0])} (${plain(c[1])}): wygrywa, gdy ${plain(c[5] ?? "")}`)))] : []),
    ...block("Przebieg", "Tura krok po kroku"),
    ...block("Zasady", "Zasady"),
    ...block("Koniec i punkty", "Koniec gry i punkty"),
    ...block("Założenia", "Co przyjąłem za Ciebie"),
    el("details", {}, el("summary", {}, "Liczby i szczegóły dla silnika"), ...["Liczby", "Stan gry", "Ruchy"].flatMap((n) => (part[n] ? [el("h3", {}, n), markdown(part[n])] : []))),
  );
}

/** The part of Markdown a rule card uses: headings, tables, lists and paragraphs. */
function markdown(text) {
  const out = el("div");
  const inline = (s) => s.replace(/\*\*|`/g, "");
  let list = null;
  let table = null;
  for (const line of text.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    if (line.startsWith("|")) {
      list = null;
      if (/^\|[\s:|-]+$/.test(line)) continue;
      table ??= out.appendChild(el("div", { style: "overflow-x:auto" })).appendChild(el("table"));
      table.append(el("tr", {}, ...line.split("|").slice(1, -1).map((cell) => el(table.rows.length ? "td" : "th", {}, inline(cell.trim())))));
      continue;
    }
    table = null;
    const heading = /^(#{1,3}) (.+)/.exec(line);
    const item = /^(\d+\.|-) (.+)/.exec(line);
    if (item) {
      list ??= out.appendChild(el(item[1] === "-" ? "ul" : "ol"));
      list.append(el("li", {}, inline(item[2])));
      continue;
    }
    list = null;
    if (heading) out.append(el(`h${heading[1].length + 1}`, {}, inline(heading[2].replace(/ \([^)]*\)$/, ""))));
    else if (line.trim()) out.append(el("p", {}, inline(line)));
  }
  return out;
}

function resultView(job) {
  const r = job.result;
  const total = r.full + r.partial + r.none;
  const bar = (n, of) => el("meter", { min: 0, max: of || 1, value: n });
  return el(
    "section",
    {},
    el("h2", {}, r.passed ? "Gra przeszła sprawdzenie" : "Gra nie przeszła do końca"),
    el("p", {}, el("a", { href: `/stol/${job.game}` }, el("strong", {}, "Otwórz stół: graj, zmieniaj liczby i zasady →"))),
    el("p", {}, `Poprawek: ${r.repairs}.`),
    el("table", {},
      el("tr", {}, el("th", {}, "Przykłady"), el("th", {}, `z ${total}`), el("th", {})),
      ...[["zgodne w całości", r.full], ["częściowo", r.partial], ["wcale", r.none]].map(([name, n]) =>
        el("tr", {}, el("td", {}, name), el("td", {}, String(n)), el("td", {}, bar(n, total)))),
      ...r.kinds.map((k) => el("tr", {}, el("td", {}, KINDS[k.kind] ?? k.kind), el("td", {}, `${k.ok} z ${k.of}`), el("td", {}, bar(k.ok, k.of)))),
    ),
    ...(r.problems.length ? [el("h3", {}, "Co jest jeszcze źle"), el("ul", {}, ...r.problems.map((p) => el("li", {}, p)))] : []),
    ...(r.changedExamples.length
      ? [el("h3", {}, "Przykłady poprawione, bo przeczyły karcie"), el("ul", {}, ...r.changedExamples.map((p) => el("li", {}, p)))]
      : []),
  );
}

/** The drawing of a built game: make it, say what is wrong, swap single pictures. */
function graphicsView(job, send, show) {
  const key = `${job.id}:grafika`;
  const wish = el("textarea", { rows: 3, maxLength: 2000, value: drafts.get(key) ?? "" });
  wish.addEventListener("input", () => drafts.set(key, wish.value));
  const pictures = (job.art ?? []).map((name) => {
    const download = button("Pobierz", async () => {
      const { svg } = await api(`/${job.id}/grafika/${name}`);
      const link = el("a", { href: URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })), download: `${name}.svg` });
      link.click();
      URL.revokeObjectURL(link.href);
    });
    const file = el("input", { type: "file", accept: ".svg,image/svg+xml" });
    file.addEventListener("change", async () => {
      try {
        await api(`/${job.id}/grafika/${name}`, { body: { svg: await file.files[0].text() } });
        show(await api(`/${job.id}`));
      } catch (error) {
        fail(error);
      }
    });
    return el("p", {}, `${name} `, download, el("label", {}, "Wgraj swoją wersję", file));
  });
  return el(
    "section",
    {},
    el("h2", {}, "Grafika"),
    ...(job.busy
      ? [el("p", {}, "Trwa praca.")]
      : job.drawn
        ? [el("label", {}, "Co poprawić w wyglądzie?", wish),
           button("Popraw grafikę", async () => {
             if (!wish.value.trim()) return (errorBox.textContent = "Najpierw napisz, co poprawić.");
             await send("grafika", { text: wish.value });
             drafts.delete(key);
           })]
        : [el("p", {}, "Ta gra ma na razie stół testowy z przyciskami."), button("Zrób grafikę planszy", () => send("grafika", {}))]),
    ...(pictures.length ? [el("details", {}, el("summary", {}, `Obrazki (${pictures.length}): można je poprawić w Penpot i wgrać`), ...pictures)] : []),
  );
}

async function list(current) {
  const [{ jobs }, options] = await Promise.all([api(""), request("/api/designs/features")]);
  if (current !== page) return;
  const order = orderForm(options);
  const phase = (j) => (j.busy ? "pracuje…" : j.phase === "built" ? (j.passed ? "gotowa" : "nie przeszła do końca") : "karta czeka na Ciebie");
  main.replaceChildren(
    el("h2", {}, "Nowa gra"),
    el("section", {}, ...order.nodes, button("Napisz kartę zasad", async () => {
      const job = await api("", { body: order.read() });
      location.hash = `g=${job.id}`;
    })),
    el("h2", {}, "Twoje gry"),
    ...(jobs.length
      ? jobs.map((j) => el("p", {}, el("a", { href: `#g=${j.id}` }, j.title ?? "Bez tytułu"), ` — ${phase(j)}`))
      : [el("p", {}, "Jeszcze żadnej.")]),
  );
}

async function jobPage(current, id) {
  const show = (job) => {
    if (current !== page) return;
    const send = async (action, body) => show(await api(`/${id}/${action}`, { body }));
    const correction = el("textarea", { rows: 3, maxLength: 2000, value: drafts.get(id) ?? "" });
    correction.addEventListener("input", () => drafts.set(id, correction.value));
    errorBox.textContent = job.error ?? "";
    const actions = job.busy
      ? [el("p", { role: "status" }, "Model pracuje. Możesz zamknąć stronę i wrócić później.")]
      : [
          ...(job.card ? [
            el("label", {}, "Co zmienić w zasadach? Napisz zwykłym tekstem.", correction),
            button("Popraw kartę", async () => {
              if (!correction.value.trim()) return (errorBox.textContent = "Najpierw napisz poprawkę.");
              await send("popraw", { text: correction.value });
              drafts.delete(id);
            }),
            button(job.phase === "built" ? "Zbuduj jeszcze raz" : "Dalej: zbuduj grę z tej karty", () => send("dalej", {})),
          ] : [button("Napisz kartę jeszcze raz", () => send("popraw", { text: "napisz" }))]),
        ];
    main.replaceChildren(
      el("p", {}, el("a", { href: "#" }, "← Wszystkie gry w warsztacie")),
      ...(job.result ? [resultView(job)] : []),
      ...(job.phase === "built" ? [graphicsView(job, send, show)] : []),
      ...actions,
      ...(job.log.length ? [el("details", { open: job.busy }, el("summary", {}, "Przebieg"), el("ul", {}, ...job.log.map((l) => el("li", {}, l))))] : []),
      ...(job.card ? [cardView(job.card)] : []),
      el("p", { className: "detail" }, `Wywołania modelu: ${job.tokens.calls}.`),
    );
    if (job.busy) setTimeout(poll, POLL_MS);
  };
  const poll = async () => {
    // Do not redraw under the fingers of somebody typing.
    if (current !== page) return;
    try {
      show(await api(`/${id}`));
    } catch (error) {
      if (current !== page) return;
      fail(error);
      if (current === page && !(error.status < 500)) setTimeout(poll, POLL_MS);
    }
  };
  show(await api(`/${id}`));
}

async function route() {
  const current = ++page;
  errorBox.textContent = "";
  if (!password) return login();
  main.replaceChildren("Wczytywanie…");
  const hash = new URLSearchParams(location.hash.slice(1));
  try {
    if (hash.get("from")) {
      const job = await api("", { body: { from: hash.get("from") } });
      location.replace(`#g=${job.id}`);
    } else if (hash.get("g")) await jobPage(current, encodeURIComponent(hash.get("g")));
    else await list(current);
  } catch (error) {
    if (current !== page) return;
    main.replaceChildren(el("p", {}, el("a", { href: "#" }, "← Warsztat")));
    fail(error);
  }
}

window.addEventListener("hashchange", route);
route();
