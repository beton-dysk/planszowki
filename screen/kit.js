// The shell of a graphical table. It runs inside the sandboxed page of one game, after the
// skill's shared code (losZ, nowa, mysl, partia, zbierz, kopia, GRY), the card texts (OP),
// the SVG art (ART) and the game's own drawing module (WIDOK). It knows no rules: it plays
// through the engine contract and lets the drawing module show a view and mark what is
// clickable. A move the drawing does not offer stays available as a button.
const ID = Object.keys(GRY)[0];
const gra = GRY[ID];
const NAMES = ["Ada", "Bartek", "Celina", "Darek", "Ewa", "Filip", "Gosia", "Heniek"];
const SEATS = ["#e8b04b", "#5ab0f0", "#e06c75", "#6fcf97", "#c792ea", "#f2915a", "#56c2c2", "#d7d3c8"];
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== false && c !== undefined));
  return node;
};
const hex = (c) => (typeof c === "string" ? Number.parseInt(c.slice(1, 7), 16) : c);

let players = Math.min(gra.gracze[1], Math.max(gra.gracze[0], 4));
let me = 0;
let change = { liczby: {}, bez: {} };
let state, rng, botRng, run = 0, resolve = null, news = [], side = "", app, textures = {}, seen = new Map(), moving = [];
/** Set while the player is telling apart several moves aimed at the same thing. */
let narrow = null;

const name = (g) => (g === me ? "Ty" : NAMES[g]);
const words = (t) => String(t).replace(/@(\d)/g, (_, g) => name(+g));
const moveName = (m) => words(gra.nazwij ? gra.nazwij(state, me, m) : JSON.stringify(m));
const sideName = (s) => (gra.nazwy || {})[s] || s;
/** A drawing module may bring its own player for a game the searching bot cannot play. */
let ownBroken = false;
const hasOwn = () => Boolean(WIDOK.bot) && !ownBroken;
/** The game's own player, held to the legal moves. */
function ownMove(s, g, random) {
  const move = WIDOK.bot(gra, s, g, random);
  const chosen = JSON.stringify(move);
  if (!gra.ruchy(s, g).some((m) => JSON.stringify(m) === chosen)) throw new Error("the game's own player chose an illegal move");
  return move;
}
/** Its player is written for one version of the rules: after a change the searching bot takes over. */
function dropOwn(error) {
  console.warn(error);
  ownBroken = true;
  $("#warn").textContent = "Bot tej gry nie pasuje do jej zasad, gra za niego bot ogólny.";
}
function botMove(s, g, random) {
  if (hasOwn()) {
    try {
      return ownMove(s, g, random);
    } catch (error) {
      dropOwn(error);
    }
  }
  return mysl(gra, s, g, 150, random).ruch;
}

/** One whole game played by the game's own player. */
function ownGame(options, i) {
  const r = losZ(i + 1);
  const s = nowa(gra, options, r);
  const bots = losZ(i * 7 + 13);
  let steps = 0;
  while (!gra.koniec(s) && steps++ < 1500) gra.zrob(s, Object.fromEntries(gra.kto(s).map((g) => [g, ownMove(s, g, bots)])), r);
  return { w: gra.koniec(s), runda: s.runda, strona: s.strona };
}

/** Win share by side, or by seat when everybody plays for themselves, and the average length. */
function ownSummary(results) {
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const shares = {};
  for (const { w, strona } of results) {
    const alone = strona.every((x) => x === "sam");
    for (const key of alone ? strona.map((_, g) => g) : new Set(strona)) {
      const seats = alone ? [key] : strona.map((x, g) => (x === key ? g : -1)).filter((g) => g >= 0);
      const label = alone ? `miejsce ${key + 1}` : sideName(key);
      (shares[label] ??= []).push(w ? Math.max(...seats.map((g) => w[g])) : 0);
    }
  }
  return { wins: Object.fromEntries(Object.entries(shares).map(([k, list]) => [k, mean(list)])), rounds: mean(results.map((r) => r.runda)) };
}

async function loadArt() {
  for (const [key, svg] of Object.entries(ART)) {
    try {
      // An SVG without a size decodes to nothing: take it from the view box.
      let source = svg;
      if (!/<svg[^>]*\swidth=/.test(source)) {
        const box = /viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/.exec(source);
        source = source.replace("<svg", `<svg width="${box ? box[1] * 4 : 256}" height="${box ? box[2] * 4 : 256}"`);
      }
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
      await image.decode();
      textures[key] = PIXI.Texture.from(image);
    } catch (error) {
      console.warn("art", key, error);
    }
  }
}

/** What the drawing module gets: the view, the legal moves and helpers around PixiJS. */
function makeKit(view, moves, bound) {
  const root = new PIXI.Container();
  app.stage.addChild(root);
  const add = (object, parent = root) => (parent.addChild(object), object);
  const paint = (g, style = {}) => {
    if (style.fill !== undefined) g.fill({ color: hex(style.fill), alpha: style.alpha ?? 1 });
    if (style.stroke !== undefined) g.stroke({ color: hex(style.stroke), width: style.width ?? 2, alpha: style.strokeAlpha ?? 1 });
    return g;
  };
  const shape = (draw, style, parent) => add(paint(draw(new PIXI.Graphics()), style), parent);
  const kit = {
    PIXI,
    stage: root,
    width: app.screen.width,
    height: app.screen.height,
    view,
    me,
    numbers: state.liczby,
    round: state.runda,
    accent: "#7debff",
    players: state.strona.map((_, g) => ({
      seat: g,
      name: name(g),
      side: view.strona ? view.strona[g] : "?",
      sideName: view.strona ? sideName(view.strona[g]) : "?",
      color: SEATS[g % SEATS.length],
      isMe: g === me,
      toMove: !gra.koniec(state) && gra.kto(state).includes(g),
    })),
    moves,
    moveName,
    narrowing: Boolean(narrow),
    picked: narrow ? [...narrow.picked] : [],
    /** A button for one move while telling moves apart: the chosen things match it exactly. */
    confirm: (move) => {
      if (narrow && moves.includes(move)) bound.confirm.push(move);
    },
    add,
    group: (x = 0, y = 0, parent) => {
      const c = add(new PIXI.Container(), parent);
      c.position.set(x, y);
      return c;
    },
    rect: (x, y, w, h, style = {}, parent) => shape((g) => (style.radius ? g.roundRect(x, y, w, h, style.radius) : g.rect(x, y, w, h)), style, parent),
    circle: (x, y, r, style = {}, parent) => shape((g) => g.circle(x, y, r), style, parent),
    poly: (points, style = {}, parent) => shape((g) => g.poly(points), style, parent),
    line: (points, style = {}, parent) => {
      const g = new PIXI.Graphics().moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1]);
      return add(g.stroke({ color: hex(style.stroke ?? "#ffffff"), width: style.width ?? 3, alpha: style.strokeAlpha ?? 1, cap: "round", join: "round" }), parent);
    },
    /** Corner points of a hexagon; flat = true for a flat top. */
    hexPoints: (cx, cy, r, flat = false) =>
      Array.from({ length: 6 }, (_, i) => (Math.PI / 3) * i + (flat ? 0 : -Math.PI / 2)).flatMap((a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]),
    hex: (cx, cy, r, style = {}, parent) => kit.poly(kit.hexPoints(cx, cy, r, style.flat), style, parent),
    /** Centre of a hex at axial (q, r) with a pointy top, relative to hex (0, 0). */
    axial: (q, r, size) => ({ x: size * Math.sqrt(3) * (q + r / 2), y: size * 1.5 * r }),
    text: (value, x, y, style = {}, parent) => {
      const t = new PIXI.Text({
        text: words(value),
        style: {
          fontFamily: "system-ui, sans-serif",
          fontSize: style.size ?? 16,
          fill: hex(style.color ?? "#f3ede0"),
          fontWeight: style.bold ? "700" : "400",
          align: style.align ?? "left",
          ...(style.wrap ? { wordWrap: true, wordWrapWidth: style.wrap } : {}),
        },
      });
      t.anchor.set(style.align === "center" ? 0.5 : style.align === "right" ? 1 : 0, style.middle ? 0.5 : 0);
      t.position.set(x, y);
      return add(t, parent);
    },
    hasArt: (key) => Boolean(textures[key]),
    /** An SVG of the game, centred on x, y, fitting a square of `size`. */
    art: (key, x, y, size, parent) => {
      const texture = textures[key];
      if (!texture) {
        const fallback = kit.group(x, y, parent);
        kit.circle(0, 0, size / 2, { fill: "#4b4260" }, fallback);
        kit.text(String(key).slice(0, 2), 0, 0, { size: size / 2.5, align: "center", middle: true }, fallback);
        return fallback;
      }
      const sprite = new PIXI.Sprite(texture);
      sprite.anchor.set(0.5);
      sprite.scale.set(size / Math.max(texture.width, texture.height));
      sprite.position.set(x, y);
      return add(sprite, parent);
    },
    /**
     * Gives an object an identity across redraws: it slides from where it was, or pops in
     * when it is new. For pawns, placed tiles and cards.
     */
    key: (object, key) => {
      const before = seen.get(key);
      const now = { x: object.x, y: object.y };
      if (!before) moving.push({ object, pop: true, t: 0, scale: object.scale.x });
      else if (before.x !== now.x || before.y !== now.y) moving.push({ object, from: before, to: now, t: 0 });
      bound.keys.set(key, now);
      return object;
    },
    /**
     * Makes an object perform a move. With several moves the kit draws the table again with
     * only those, so that the player can tell them apart by clicking on the board. While it
     * does, an object is a choice only if it stands for some of the moves, not all of them.
     */
    click: (object, list, options = {}) => {
      const wanted = (Array.isArray(list) ? list : [list]).filter((m) => moves.includes(m));
      if (!wanted.length) return false;
      // One of two identical cards may narrow nothing and still be a step of the choice.
      const tells = !narrow || wanted.length < moves.length || (options.id !== undefined && !narrow.picked.includes(options.id));
      if (tells) {
        wanted.forEach((m) => bound.moves.add(m));
        if (narrow) bound.narrows++;
      }
      object.eventMode = "static";
      object.cursor = "pointer";
      object.on("pointerover", () => (object.alpha = 0.8));
      object.on("pointerout", () => (object.alpha = 1));
      // A click on what does not tell them apart gives up the choice.
      object.on("pointertap", (event) => (tells ? pick(wanted, event.client.x, event.client.y, options.id) : cancel()));
      if (tells && options.outline !== false) bound.outlines.push(object);
      return true;
    },
  };
  return { kit, root, add };
}

/** Moves that lead to the very same position need no question: keep one of each. */
function distinct(list) {
  if (list.length < 2 || gra.kto(state).length > 1) return list;
  const found = new Map();
  for (const m of list) {
    try {
      const copy = kopia(state);
      gra.zrob(copy, { [me]: m }, losZ(1));
      const after = JSON.stringify(copy);
      if (!found.has(after)) found.set(after, m);
    } catch (error) {
      console.warn("distinct", error);
      return list;
    }
  }
  return [...found.values()];
}

function menuOf(list, x, y) {
  const menu = $("#menu");
  menu.replaceChildren(...list.map((m) => el("button", { onclick: () => (menu.style.display = "none", choose(m)) }, moveName(m))), el("button", { onclick: () => (menu.style.display = "none", cancel()) }, "anuluj"));
  menu.style.display = "block";
  menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + "px";
  menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + "px";
}

function pick(list, x, y, id) {
  $("#menu").style.display = "none";
  const left = distinct(list);
  if (left.length === 1) return choose(left[0]);
  narrow = { moves: left, picked: [...(narrow?.picked ?? []), ...(id ? [id] : [])], at: { x, y } };
  // Drawing destroys the object being clicked: let the click finish first.
  setTimeout(draw);
}

function cancel() {
  if (!narrow) return;
  narrow = null;
  setTimeout(draw);
}

function choose(move) {
  const done = resolve;
  resolve = null;
  narrow = null;
  $("#menu").style.display = "none";
  done?.(move);
}

addEventListener("keydown", (event) => event.key === "Escape" && cancel());

function fallback(error) {
  const box = $("#broken");
  box.style.display = "block";
  const blocks = gra.pokaz ? gra.pokaz(state, me) : [];
  box.replaceChildren(
    el("p", {}, `Grafika tej gry ma błąd: ${error.message}. Grać można dalej przyciskami. Napisz to w warsztacie przy „Popraw grafikę”.`),
    ...blocks.map((b) => el("p", {}, `${b.t ? b.t + ": " : ""}${words(JSON.stringify(b.liczby ?? b.karty ?? b.lista ?? b.pasek ?? b.gracze ?? b.siatka?.pola?.map((p) => p.znaki.map((z) => z[0]).join(" ")) ?? ""))}`)),
  );
}

function draw() {
  const winners = gra.koniec(state);
  const mine = resolve !== null;
  if (!mine) narrow = null;
  const moves = narrow ? narrow.moves : mine ? gra.ruchy(state, me) : [];
  const bound = { moves: new Set(), outlines: [], keys: new Map(), confirm: [], narrows: 0 };
  app.stage.removeChildren().forEach((c) => c.destroy({ children: true }));
  moving = [];
  $("#broken").style.display = "none";
  try {
    const { kit, root } = makeKit(gra.widzi(state, me), moves, bound);
    WIDOK.draw(kit);
    seen = bound.keys;
    for (const object of bound.outlines) {
      if (object.destroyed) continue;
      const b = object.getBounds();
      root.addChild(new PIXI.Graphics().roundRect(b.x - 3, b.y - 3, b.width + 6, b.height + 6, 9).stroke({ color: 0x7debff, width: 2 }));
    }
  } catch (error) {
    console.error(error);
    bound.moves.clear();
    fallback(error);
  }
  // A drawing that cannot tell these moves apart on the board: list them after all.
  if (narrow && !bound.narrows && !bound.confirm.length) {
    const { moves: left, at } = narrow;
    narrow = null;
    draw();
    return menuOf(left, at.x, at.y);
  }
  const status = $("#status");
  status.className = mine ? "mine" : "";
  status.textContent = winners
    ? winners[me] >= 1 ? "Wygrywasz!" : winners[me] > 0 ? "Dzielisz wygraną" : "Przegrywasz"
    : mine ? (narrow ? "Wskaż dokładniej na planszy" : gra.kto(state).length > 1 ? "Wszyscy wybierają naraz. Twój wybór" : "Twój ruch") : `${name(gra.kto(state)[0])} myśli…`;
  const rest = moves.filter((m) => !bound.moves.has(m));
  const tray = $("#tray");
  if (winners) {
    const who = winners.flatMap((w, g) => (w > 0 ? [name(g)] : []));
    tray.replaceChildren(el("b", {}, who.length ? `Wygrywa: ${who.join(", ")}` : "Nikt nie wygrywa"), el("button", { className: "go", onclick: start }, "Jeszcze raz"));
  } else if (narrow) {
    tray.replaceChildren(
      ...[...new Set([...bound.confirm, ...rest])].map((m) => el("button", { className: "go", onclick: () => choose(m) }, moveName(m))),
      el("button", { onclick: cancel }, "cofnij wybór"),
    );
  } else if (rest.length) {
    tray.replaceChildren(...rest.map((m) => el("button", { onclick: () => choose(m) }, moveName(m))));
  } else tray.replaceChildren(el("span", {}, mine ? "Kliknij na planszy." : ""));
  $("#news").replaceChildren(...news.slice(-3).map((t) => el("p", { title: words(t) }, words(t))));
}

function animate(ticker) {
  for (const m of moving) {
    if (m.object.destroyed || m.t >= 1) continue;
    m.t = Math.min(1, m.t + ticker.deltaMS / 420);
    const e = 1 - (1 - m.t) ** 3;
    if (m.pop) m.object.scale.set(m.scale * (1 + 0.35 * (1 - e)));
    else m.object.position.set(m.from.x + (m.to.x - m.from.x) * e, m.from.y + (m.to.y - m.from.y) * e);
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function start() {
  run++;
  const seed = Date.now() % 1e9;
  rng = losZ(seed);
  botRng = losZ(seed + 7);
  state = nowa(gra, { gracze: players, ...change }, rng);
  me = Math.min(me, players - 1);
  news = [];
  seen = new Map();
  resolve = null;
  narrow = null;
  loop(run);
}

async function loop(current) {
  while (current === run) {
    if (gra.koniec(state)) return draw();
    const toMove = gra.kto(state);
    const choices = {};
    if (toMove.includes(me)) {
      const moves = gra.ruchy(state, me);
      if (moves.length === 1 && toMove.length > 1) choices[me] = moves[0];
      else {
        choices[me] = await new Promise((r) => ((resolve = r), draw()));
        if (current !== run) return;
      }
    }
    const others = toMove.filter((g) => g !== me);
    if (others.length) {
      draw();
      await wait(others.length > 1 ? 120 : 650);
      for (const g of others) {
        if (current !== run) return;
        choices[g] = botMove(state, g, botRng);
      }
    }
    if (current !== run) return;
    const before = kopia(state);
    gra.zrob(state, choices, rng);
    const told = gra.opowiedz
      ? gra.opowiedz(before, choices, state, me)
      : Object.entries(choices).map(([g, m]) => `@${g}: ${gra.nazwij ? gra.nazwij(before, +g, m) : JSON.stringify(m)}`);
    news.push(...told);
    if (side === "history") panel("history", true);
  }
}

/** Time a comparison may take; a heavy game is judged from fewer, shallower games. */
const COMPARE_MS = 60_000;

async function compare(out) {
  const changed = Object.keys(change.liczby).length + Object.keys(change.bez).length > 0;
  if (hasOwn()) {
    try {
      return await compareOwn(out, changed);
    } catch (error) {
      dropOwn(error);
    }
  }
  const results = [[], []];
  const progress = el("p", {}, "Boty grają…");
  out.replaceChildren(progress);
  await wait(20);
  const begun = Date.now();
  let playouts = 50;
  for (let i = 0; i < 40 && (i < 2 || Date.now() - begun < COMPARE_MS); i++) {
    for (let w = 0; w < (changed ? 2 : 1); w++) {
      results[w].push(partia(gra, { gracze: players, ...(w ? change : {}), boty: () => playouts }, i + 1));
      await wait(0);
    }
    // The first pair tells how heavy the game is.
    if (i === 0 && Date.now() - begun > 4000) playouts = Date.now() - begun > 12000 ? 6 : 15;
    progress.textContent = `Boty grają: ${i + 1} partii, ${Math.round((Date.now() - begun) / 1000)} s`;
    if (!out.isConnected) return;
  }
  const N = results[0].length;
  const A = zbierz(results[0]);
  const B = changed ? zbierz(results[1], Object.keys(A.strony)) : null;
  const pct = (x) => (x == null ? "–" : Math.round(x * 100) + "%");
  const rows = [];
  for (const s in A.strony) if (s !== "sam") rows.push([`wygrywa ${sideName(s)}`, pct(A.strony[s].wynik), B && pct(B.strony[s]?.wynik)]);
  if (A.strony.sam) A.miejsca.forEach((v, g) => rows.push([`wygrywa miejsce ${g + 1}`, pct(v), B && pct(B.miejsca[g])]));
  rows.push(["koniec w rundzie", A.rundy, B && B.rundy], ["wszystko jedno, co zrobisz", pct(A.obojetne), B && pct(B.obojetne)]);
  const line = (tag, cells) => el("tr", {}, ...cells.map((c) => el(tag, {}, String(c ?? "–"))));
  const few = N < 20 ? " To bardzo mało partii: traktuj wynik tylko jako wskazówkę." : "";
  out.replaceChildren(
    el("table", {}, line("th", [`${N} partii`, "karta", ...(B ? ["po zmianie"] : [])]), ...rows.map((r) => line("td", B ? r : r.slice(0, 2)))),
    el("p", {}, `Różnice poniżej 20 punktów procentowych mogą być przypadkiem.${few} Boty nie rozmawiają i nie blefują.`),
  );
}

async function compareOwn(out, changed) {
  const progress = el("p", {}, "Boty grają…");
  out.replaceChildren(progress);
  await wait(20);
  const results = [[], []];
  const begun = Date.now();
  let shown = begun;
  for (let i = 0; i < 400 && (i < 2 || Date.now() - begun < COMPARE_MS); i++) {
    results[0].push(ownGame({ gracze: players }, i));
    if (changed) results[1].push(ownGame({ gracze: players, ...change }, i));
    // Give the page a moment to redraw and to react.
    if (Date.now() - shown > 200) {
      progress.textContent = `Boty grają: ${i + 1} partii, ${Math.round((Date.now() - begun) / 1000)} s`;
      await wait(0);
      shown = Date.now();
      if (!out.isConnected) return;
    }
  }
  const A = ownSummary(results[0]);
  const B = changed ? ownSummary(results[1]) : null;
  const pct = (x) => (x == null ? "–" : Math.round(x * 100) + "%");
  const rows = [...Object.keys(A.wins).map((k) => [`wygrywa ${k}`, pct(A.wins[k]), B && pct(B.wins[k])]), ["koniec w rundzie", A.rounds.toFixed(1), B && B.rounds.toFixed(1)]];
  const line = (tag, cells) => el("tr", {}, ...cells.map((c) => el(tag, {}, String(c ?? "–"))));
  out.replaceChildren(
    el("table", {}, line("th", [`${results[0].length} partii`, "karta", ...(B ? ["po zmianie"] : [])]), ...rows.map((r) => line("td", B ? r : r.slice(0, 2)))),
    el("p", {}, "Liczone botami z prostą regułą tej gry. Ludzie zagrają inaczej."),
  );
}

function panel(which, refresh) {
  const box = $("#side");
  if (!refresh && side === which) {
    side = "";
    box.className = "";
    return;
  }
  side = which;
  box.className = "open";
  const close = el("button", { onclick: () => panel(which) }, "Zamknij");
  if (which === "rules") box.replaceChildren(close, el("div", { innerHTML: OP[ID].zasady }));
  if (which === "history") box.replaceChildren(close, el("h2", {}, "Co się działo"), ...news.slice().reverse().map((t) => el("p", {}, words(t))));
  if (which === "change") {
    const select = (values, value, onchange) => {
      const node = el("select", {}, ...values.map(([v, t]) => el("option", { value: v }, t)));
      node.value = value;
      node.onchange = () => onchange(+node.value);
      return node;
    };
    const [min, max] = gra.gracze;
    const out = el("div");
    box.replaceChildren(
      close,
      el("h2", {}, "Partia"),
      el("label", {}, "Grasz jako", select(Array.from({ length: players }, (_, g) => [g, `${NAMES[g]} (miejsce ${g + 1})`]), me, (v) => ((me = v), start()))),
      el("label", {}, "Graczy", select(Array.from({ length: max - min + 1 }, (_, i) => [min + i, String(min + i)]), players, (v) => ((players = v), (me = Math.min(me, v - 1)), start(), panel("change", true)))),
      el("h2", {}, "Liczby"),
      ...Object.entries(gra.liczby).map(([key, value]) => {
        const set = (v) => {
          if (v === value) delete change.liczby[key];
          else change.liczby[key] = v;
        };
        // A number that picks a variant is shown as the names of the variants.
        const names = gra.opcje?.[key];
        if (names) return el("label", {}, OP[ID].liczby[key] || key, select(names.map((t, i) => [i, t]), change.liczby[key] ?? value, set));
        const input = el("input", { type: "number", step: "any", value: change.liczby[key] ?? value });
        input.onchange = () => {
          const v = +input.value;
          if (input.value !== "" && Number.isFinite(v)) set(v);
        };
        return el("label", {}, OP[ID].liczby[key] || key, input);
      }),
      el("h2", {}, "Zasady"),
      ...Object.entries(gra.zasady || {}).filter(([, r]) => !r.stala).map(([key, rule]) => {
        const input = el("input", { type: "checkbox", checked: !change.bez[key] });
        input.onchange = () => (input.checked ? delete change.bez[key] : (change.bez[key] = true));
        return el("label", {}, rule.opis, input);
      }),
      el("p", {}, "Zmiany działają od nowej partii."),
      el("p", {}, el("button", { className: "go", onclick: start }, "Zagraj po zmianie"), " ", el("button", { onclick: () => compare(out) }, "Porównaj")),
      out,
    );
  }
}

async function boot() {
  $("#title").textContent = gra.nazwa;
  $("#tools").replaceChildren(
    el("button", { onclick: () => panel("rules") }, "Zasady"),
    el("button", { onclick: () => panel("history") }, "Historia"),
    el("button", { onclick: () => panel("change") }, "Zmień grę"),
    el("button", { onclick: start }, "Nowa partia"),
    el("button", { onclick: () => (location.href = "/warsztat.html") }, "Warsztat"),
  );
  app = new PIXI.Application();
  const board = $("#board");
  await app.init({ resizeTo: board, background: WIDOK.background ?? "#17131f", antialias: true, resolution: devicePixelRatio, autoDensity: true });
  board.prepend(app.canvas);
  app.ticker.add(animate);
  await loadArt();
  new ResizeObserver(() => {
    app.resize();
    if (state) draw();
  }).observe(board);
  start();
}
boot();
