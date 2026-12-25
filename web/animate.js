// Shows what happened since the last redraw: flights between zones, a highlight and a Polish log.
// Everything comes from the events of the seat and from what the seat's table already shows.
import { el, icon } from "./render.js";

const FLIGHT_MS = 600;
const PAUSE_MS = 700;
/** Older moves of a long backlog are only logged. */
const ANIMATED_MOVES = 8;
/** Pieces of one event that fly; the rest would only repeat them. */
const MAX_GHOSTS = 4;

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** "tokens:1" is the zone "tokens" of player 1 (or row 1 of a shared zone). */
function parse(zone) {
  const [base, index] = String(zone).split(":");
  return { base, index };
}

/** The node of a zone name on a drawn table, or null. */
function locate(root, zone) {
  if (!root || typeof zone !== "string") return null;
  const { base, index } = parse(zone);
  // Views often name a zone slightly differently, e.g. "reserve" and "reserved".
  const keys = [base, `${base}d`, `${base}s`];
  const zones = [...root.querySelectorAll("[data-zone]")];
  const find = (list) => keys.map((key) => list.find((z) => z.dataset.zone === key)).find(Boolean);
  const player = index === undefined ? null : root.querySelector(`[data-seat="${Number(index)}"]`);
  const mine = player && find(zones.filter((z) => player.contains(z)));
  if (mine) return mine;
  const shared = find(zones.filter((z) => !z.closest("[data-seat]")));
  if (shared) return shared.querySelector(`[data-row="${Number(index)}"]`) ?? shared;
  // A deck is drawn inside its row of a shared zone.
  if (base === "deck") return root.querySelector(`[data-row="${Number(index ?? 0)}"] [data-deck]`);
  return player;
}

/** The ids of the pieces an event moves; null stands for a piece this seat cannot see. */
function pieces(event) {
  if (Array.isArray(event.cards)) return event.cards;
  const id = event.token ?? event.good ?? event.card ?? event.patron;
  if (id === undefined) return Array.from({ length: event.count ?? 1 }, () => null);
  return Array.from({ length: event.count ?? 1 }, () => id);
}

const itemIn = (zone, id) =>
  zone && id !== null ? [...zone.querySelectorAll("[data-item]")].find((i) => i.dataset.item === String(id)) : undefined;

/** Highlights where the pieces of a move ended up. Returns the marked nodes. */
export function mark(root, events) {
  const nodes = events.flatMap((event) => {
    if (event.type !== "move") return [];
    const zone = locate(root, event.to);
    if (!zone) return [];
    const items = pieces(event).map((id) => itemIn(zone, id)).filter(Boolean);
    return items.length ? items : [zone];
  });
  for (const node of nodes) node.classList.add("latest");
  return nodes;
}

/**
 * One Polish sentence per actor of a move. `name(seat)` names a player, `symbols` come from
 * the presentation file and `roots` are the tables before and after the move. A table that
 * is not in the page (the canvas) gives `card(event, id)` and `zoneTitle(zone)` instead.
 */
export function describe(events, { name, symbols, roots = [], card, zoneTitle }) {
  const symbol = (id) => own(symbols, id)?.name ?? String(id);

  /** The title of a zone as the table shows it; its English name is never shown. */
  const title = (zone) => {
    if (parse(zone).base === "deck") return "talia";
    if (zoneTitle) return zoneTitle(zone);
    for (const root of roots) {
      const heading = locate(root, zone)?.closest("[data-zone]")?.querySelector("h3");
      if (heading) return heading.textContent;
    }
    return "";
  };

  /** A card or another piece, in the words its own box on the table uses. */
  const thing = (event, id) => {
    if (id === null) return "zakryta karta";
    const words = card?.(event, id);
    if (words) return `karta (${words.split(", koszt:")[0]})`;
    for (const root of roots) {
      for (const zone of [event.to, event.from]) {
        const label = itemIn(locate(root, zone), id)?.getAttribute("aria-label");
        if (label) return `karta (${label.split(", koszt:")[0]})`;
      }
    }
    return "karta";
  };

  const said = new Map();
  const say = (seat, text, verb) => {
    if (!said.has(seat)) said.set(seat, []);
    const texts = said.get(seat);
    const last = texts.at(-1);
    // "bierze: a" and "bierze: b" become one list.
    if (verb && last?.verb === verb) last.text += `, ${text}`;
    else texts.push({ verb, text });
  };

  for (const event of events) {
    const { seat } = event;
    if (event.type === "wave") say(undefined, "Nadchodzi nowa fala.");
    // Moves of nobody, such as a new card dealt to the market, are only animated.
    if (seat === undefined) continue;
    if (event.type === "pass") say(seat, "pasuje");
    else if (event.type === "offer") say(seat, `proponuje: odda ${symbol(event.give)} za ${symbol(event.want)}`);
    else if (event.type === "answer") say(seat, event.accept ? "przyjmuje ofertę" : "odrzuca ofertę");
    else if (event.type === "withdraw") say(seat, "wycofuje ofertę");
    else if (event.type === "move") {
      const from = parse(event.from);
      const to = parse(event.to);
      const token = event.token ?? event.good;
      if (token !== undefined) {
        const what = `${event.count ?? 1}× ${symbol(token)}`;
        if (from.index === String(seat) && to.index !== undefined) say(seat, `daje: ${what} → ${name(Number(to.index))}`);
        else if (from.index === String(seat)) say(seat, what, "oddaje");
        else say(seat, what, "bierze");
      } else {
        const what = event.patron !== undefined ? thing(event, event.patron).replace(/^karta/, "mecenas") : thing(event, pieces(event)[0]);
        const count = Array.isArray(event.cards) && event.cards.length > 1 ? ` i jeszcze ${event.cards.length - 1}` : "";
        const route = [title(event.from), title(event.to)];
        say(seat, route.every(Boolean) ? `${what}${count}: ${route[0]} → ${route[1]}` : `przekłada: ${what}${count}`);
      }
    } else say(seat, "wykonuje ruch");
  }

  return [...said].map(([seat, parts]) => {
    const texts = parts.map(({ verb, text }) => (verb ? `${verb}: ${text}` : text));
    if (seat === undefined) return texts.join(" ");
    const who = name(seat);
    return `${who[0].toUpperCase()}${who.slice(1)} – ${texts.join("; ")}.`;
  });
}

/** What flies: a copy of the piece as the table shows it, or a stand-in. */
function ghost(source, event, id, symbols) {
  let node;
  if (source) node = source.cloneNode(true);
  else if (event.token !== undefined || event.good !== undefined) node = el("div", { className: "token" }, icon(own(symbols, id)));
  else node = el("div", { className: "card back" }, "?");
  node.classList.remove("latest", "playable");
  node.classList.add("ghost");
  node.setAttribute("aria-hidden", "true");
  return node;
}

async function fly(root, events, symbols) {
  if (reducedMotion() || document.hidden) return;
  const flights = [];
  let delay = 0;
  for (const event of events) {
    if (event.type !== "move") continue;
    const from = locate(root, event.from);
    const to = locate(root, event.to);
    if (!from || !to) continue;
    for (const id of pieces(event).slice(0, MAX_GHOSTS)) {
      const source = itemIn(from, id);
      const start = (source ?? from).getBoundingClientRect();
      const end = (itemIn(to, id) ?? to).getBoundingClientRect();
      const node = ghost(source, event, id, symbols);
      if (source) Object.assign(node.style, { width: `${start.width}px`, height: `${start.height}px` });
      document.body.append(node);
      // Both ends are the centres of the boxes.
      const at = (box) =>
        `translate(${box.left + (box.width - node.offsetWidth) / 2}px, ${box.top + (box.height - node.offsetHeight) / 2}px)`;
      const animation = node.animate([{ transform: at(start) }, { transform: at(end) }], {
        duration: FLIGHT_MS,
        delay,
        easing: "ease-in-out",
        fill: "both",
      });
      // The timer covers browsers that never finish an animation, e.g. in a background tab.
      flights.push(Promise.race([animation.finished, sleep(FLIGHT_MS + delay + 200)]).finally(() => node.remove()));
      delay += 120;
    }
  }
  await Promise.all(flights);
}

/**
 * Plays `moves` (the events since the last redraw) one after another on the old table `stage`.
 * `log(sentence)` gets every sentence; `alive()` turns false when the page was left.
 */
export async function replay(moves, { stage, next, symbols, name, log, alive }) {
  for (const [index, { events }] of moves.entries()) {
    if (!alive()) return;
    for (const sentence of describe(events, { name, symbols, roots: [stage, next] })) log(sentence);
    if (index < moves.length - ANIMATED_MOVES || document.hidden) continue;
    await fly(stage, events, symbols);
    const marked = mark(stage, events);
    await sleep(PAUSE_MS);
    for (const node of marked) node.classList.remove("latest");
  }
}
