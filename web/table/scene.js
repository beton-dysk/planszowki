// The canvas table: lays the pieces out for the window, handles clicks and flies the pieces of
// the last moves. What is shown comes from model.js, the pieces from components.js and seats.js.
import { Application, Container, Graphics, Rectangle, Sprite, Texture } from "../vendor/pixi.js";
import { createPictures } from "./assets.js";
import { AWARD, THEME, awardRow, button, cardFace, clickable, countPlate, deck, pairBadge, stack, text, token } from "./components.js";
import { entryText } from "./log.js";
import { awardNeeds, awardSlots, details, exact, findCard, missing, pairMark, parseZone, pieces, sameZone, toggle, turnHint, verb } from "./model.js";
import { OPPONENT, opponent, order, ownArea, playerCard, written } from "./seats.js";

const FLIGHT_MS = 550;
const PAUSE_MS = 450;
const LATEST_MS = 1800;
/** Older moves of a long backlog are not animated. */
const ANIMATED_MOVES = 8;
const MAX_GHOSTS = 6;
/** Extra moves shown as buttons on the table; more are left to the list. */
const MAX_EXTRA = 4;
/** The room beside a shared stack for its number and mark. */
const BESIDE = 44;
/** Room left at the sides of the opponents for the buttons in the corners. */
const CORNER = 108;
/** The room of the page's two buttons above the own area. */
const BUTTONS = 340;
/** The tab on the own area that says whose turn it is. */
const TAB_HEIGHT = 40;
/** How much of the own area shows on the turns of others. */
const WAITING_ALPHA = 0.5;
/** The short movement when the turn comes to the seat. */
const TURN_MS = 450;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (value, from, to) => Math.min(to, Math.max(from, value));
const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const countOf = (list, id) => list.filter((x) => x === id).length;

/** A soft round light that fades into the table; one texture for every player. */
function lightTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(186, 162, 255, 0.46)");
  gradient.addColorStop(0.55, "rgba(170, 146, 240, 0.3)");
  gradient.addColorStop(1, "rgba(150, 130, 220, 0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  return Texture.from(canvas);
}

/**
 * `onLayout` gets where the page's buttons belong, as `{ right, bottom }` in pixels above the own
 * area, or null when the layout has no such place.
 */
export async function createScene(host, { game, openList, onLayout }) {
  const app = new Application();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  await app.init({ backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: dpr, preference: "webgl" });
  // A narrow table is taller than the screen: touches must still scroll it.
  app.renderer.events.autoPreventDefault = false;
  app.canvas.style.touchAction = "manipulation";
  app.canvas.setAttribute("role", "img");
  app.canvas.setAttribute("aria-label", "Stół gry. Wszystkie ruchy są też pod przyciskiem „Co mogę zrobić”.");
  host.append(app.canvas);

  const pictures = createPictures(game);
  const glow = lightTexture();
  const state = {
    table: null,
    info: null,
    selection: { zone: null, ids: [] },
    popover: null,
    /** The seat whose pieces are shown enlarged. */
    details: null,
    /** The log entries of the others since the previous turn of the seat. */
    recent: [],
    latest: [],
    busy: false,
  };
  let shown = null;
  let latestTimer;
  let gone = false;

  /** The window as the layout sees it. */
  function frame() {
    const width = host.clientWidth || window.innerWidth;
    const height = host.clientHeight || window.innerHeight;
    const narrow = width < 900 || width / height < 1.15;
    if (narrow) return { narrow, width, height, W: 720, scale: width / 720 };
    const W = clamp((width / height) * 900, 1320, 1900);
    return { narrow, width, height, W, H: 900, scale: Math.min(width / W, height / 900) };
  }

  /** Builds the display tree of `table`; `items` records the box of every piece. */
  function compose(table, live) {
    const view = frame();
    const root = new Container();
    const items = [];
    const toRoot = (node, x, y, w, h) => {
      for (let n = node; n && n !== root; n = n.parent) {
        x = n.position.x + (x - n.pivot.x) * n.scale.x;
        y = n.position.y + (y - n.pivot.y) * n.scale.y;
        w *= n.scale.x;
        h *= n.scale.y;
      }
      return { x, y, width: w, height: h };
    };
    const registered = [];
    const { info } = state;
    const selection = live ? state.selection : { zone: null, ids: [] };
    const ui = {
      symbols: table.symbols,
      pictures,
      resolution: dpr * Math.max(1, view.scale),
      model: table,
      toMove: info.toMove,
      winners: info.result?.winners ?? [],
      register: (node, meta) => registered.push({ node, meta }),
      lifted: (zoneName, id) => (selection.zone === zoneName ? countOf(selection.ids, id) : 0),
      onToken,
      onCard,
      onPlayer,
    };
    const add = (node, x, y, meta, parent = root) => {
      node.position.set(x, y);
      parent.addChild(node);
      if (meta) ui.register(node, meta);
      return node;
    };
    const press = (label, x, y, onTap, options = {}) => {
      const node = button(ui, label, onTap, options);
      const { boxWidth: w, boxHeight: h } = node;
      const playable = options.enabled !== false;
      return add(node, x, y, { kind: "button", zone: "buttons", id: label, label, playable, ox: -w / 2, oy: -h / 2, w, h });
    };
    const zoneBox = (name, x, y, w, h) => add(new Container(), x, y, { kind: "zone", zone: name, w, h });

    const { W } = view;
    const me = table.players.find((p) => p.me);
    const count = table.players.length;
    const others = me
      ? Array.from({ length: count - 1 }, (_, i) => table.players[(me.seat + 1 + i) % count])
      : table.players;
    const shared = table.banks.flatMap((bank) => bank.tokens.map((t) => ({ ...t, bank })));
    // Awards have a list of their own; without a market the other shared cards take the middle.
    const awards = table.sides.filter((s) => s.award);
    const shown = table.sides.filter((s) => !s.award);
    const rows = table.rows.length ? table.rows : shown.map((s) => ({ name: s.name, deck: null, cards: s.cards }));
    const sides = table.rows.length ? shown : [];
    const sideCards = sides.flatMap((s) => s.cards);
    const slots = awards.flatMap((side) => awardSlots(table, side).map((slot) => ({ ...slot, side })));
    const columns = Math.max(1, ...rows.map((r) => r.cards.length + (r.deck ? 1 : 0)));
    const extra = table.options
      .map((option, index) => ({ option, index }))
      .filter(({ index }) => !table.reached.has(index));

    const marketCard = (card, x, y, w, h) => playerCard(ui, root, card, x, y, w, h);
    const rowsAt = (x0, top, w, h, gapX, gapY) =>
      rows.forEach((row, r) => {
        const y = top + r * (h + gapY);
        let x = x0;
        zoneBox(row.name, x0, y, columns * (w + gapX) - gapX, h);
        if (row.deck) {
          const pile = deck(ui, row.deck, w, h);
          if (row.deck.moves.length) clickable(pile, () => onDeck(row.deck));
          add(pile, x, y, {
            kind: "deck",
            zone: row.deck.zone,
            id: row.deck.id,
            count: row.deck.n,
            label: row.deck.label,
            playable: row.deck.moves.length > 0,
            w,
            h,
          });
          x += w + gapX;
        }
        for (const card of row.cards) {
          marketCard(card, x, y, w, h);
          x += w + gapX;
        }
      });

    /** One place of the award list at x,y, with the viewing seat's progress. */
    const awardAt = ({ id, card, side }, x, y, scale) => {
      const needs = card ? awardNeeds(table, card) : [];
      const node = awardRow(ui, card, needs);
      node.scale.set(scale);
      if (card?.moves.length) clickable(node, () => onCard(card));
      const meta = card
        ? { kind: "card", zone: side.name, id, label: card.label, needs, playable: card.moves.length > 0, glow: card.glow }
        : { kind: "slot", zone: side.name, id };
      add(node, x, y, { ...meta, w: AWARD.width, h: AWARD.height });
    };

    /** One shared stack with its number and "take two" mark beside; 0,0 is the bottom disc. */
    const bankStack = (entry, x, y, d) => {
      const { id, n, moves, bank } = entry;
      const lifted = ui.lifted(bank.name, id);
      const node = stack(ui, id, { count: n, size: d, step: d * 0.11, lifted });
      if (moves.length) clickable(node, () => onToken(bank, id));
      const pair = pairMark(table, bank, entry);
      add(node, x, y, {
        kind: "stack",
        zone: bank.name,
        id,
        count: n,
        playable: moves.length > 0,
        lifted,
        pair,
        ox: -d / 2,
        oy: -d / 2,
        w: d,
        h: d,
      });
      const beside = x + d / 2 + BESIDE / 2 + 6;
      add(countPlate(ui, n, 34), beside, y + d / 2 - 17);
      if (pair) add(pairBadge(ui, pair === "now"), beside, y + d / 2 - 56);
    };

    /** The confirm button of the lifted tokens, or the moves no piece stands for. */
    const actions = (x, y) => {
      const chosen = selection.zone && [...table.banks, ...(me?.banks ?? [])].find((b) => b.name === selection.zone);
      if (chosen && selection.ids.length) {
        const matches = exact(selection.ids, chosen.moves);
        const labels = matches.map((m) => `${verb(table.options[m.index])} ${selection.ids.length}`);
        const distinct = new Set(labels).size === labels.length;
        const list = matches.length
          ? matches.map((m, i) => ({
              label: distinct ? labels[i] : String(table.options[m.index].label ?? labels[i]),
              index: m.index,
            }))
          : [{ label: missing(selection.ids, chosen.moves) ? `Jeszcze ${missing(selection.ids, chosen.moves)}` : "…" }];
        list.forEach((b, i) =>
          press(b.label, x - 24, y - i * 48, () => play(b.index), { enabled: b.index !== undefined }),
        );
        press("✕", x + 76, y, clear, { primary: false, minWidth: 40 });
        return;
      }
      if (extra.length > MAX_EXTRA) return void press(`Więcej ruchów (${extra.length})`, x, y, openList, { primary: false });
      extra.forEach(({ option, index }, i) =>
        press(shortLabel(option), x, y - i * 48, () => play(index), { primary: false, size: 18 }),
      );
    };

    /** What one player did: their turn number, a few words and the pieces they speak of. */
    const entryStrip = (entry) => {
      const strip = new Container();
      add(order(ui, table.players[entry.seat] ?? { seat: entry.seat }, 12), 12, 0, null, strip);
      let at = 32;
      const say = (words) => {
        const node = text(ui, words, { size: 19, color: THEME.cream, anchor: [0, 0.5], font: THEME.digits });
        add(node, at, 0, null, strip);
        at += node.width + 8;
      };
      entry.parts.forEach((part, i) => {
        if (i) at += 8;
        say(part.words);
        for (const piece of part.pieces) {
          if (piece.kind === "card") {
            add(cardFace(ui, { ...piece.card, title: undefined }, 26, 36), at, -18, null, strip);
            at += 34;
            continue;
          }
          for (let n = 0; n < Math.min(piece.count, 8); n++) {
            add(token(ui, piece.id, 28), at + 14, 0, null, strip);
            at += 31;
          }
        }
      });
      return { strip, width: at, label: entryText(entry, () => `gracz ${entry.seat + 1}`) };
    };

    /** Places one entry at x,y and records it for tests. */
    const noteAt = ({ strip, width, label }, x, y, s) => {
      strip.scale.set(s);
      add(strip, x, y, { kind: "note", zone: "note", label, oy: -18, w: width, h: 36 });
    };

    /** Every move of the others since the previous turn, in one line from `x` on. */
    const notes = (x, y) => {
      const list = state.recent.map(entryStrip);
      const gap = 26;
      const total = list.reduce((sum, e) => sum + e.width + gap, -gap);
      // The page's buttons stand at the right end, just below the line.
      const right = W - BUTTONS;
      const s = Math.min(1, (right - 12) / total);
      let at = Math.max(12, Math.min(x, right - total * s));
      for (const entry of list) {
        noteAt(entry, at, y, s);
        at += (entry.width + gap) * s;
      }
    };

    /** A soft light behind the player to move. */
    const lights = [];
    const light = (x, y, width, height) => {
      const node = new Sprite(glow);
      node.anchor.set(0.5);
      node.setSize(width, height);
      node.position.set(x, y);
      node.eventMode = "none";
      root.addChildAt(node, 0);
      lights.push(node);
    };
    let tab = null;

    /** Whose turn it is and what can be done, on the edge of the own area nearest the table. */
    const turnTab = (x, bottom) => {
      const mine = info.toMove === me.seat;
      const other = table.players[info.toMove];
      const [title, hint] = info.result
        ? ["Koniec gry", ""]
        : mine
          ? ["Twoja tura", turnHint(table.options)]
          : [`Tura: Gracz ${info.toMove + 1}`, other?.bot ? "bot gra" : "czekasz"];
      const node = new Container();
      const head = text(ui, title, { size: 24, color: mine ? THEME.ink : THEME.cream, anchor: [0, 0.5] });
      const more = text(ui, hint, { size: 17, color: mine ? THEME.ink : THEME.quiet, anchor: [0, 0.5], font: THEME.digits });
      const width = 24 + head.width + (hint ? 18 + more.width : 0) + 24;
      head.position.set(24, TAB_HEIGHT / 2);
      more.position.set(24 + head.width + 18, TAB_HEIGHT / 2 + 2);
      node.addChild(
        new Graphics()
          .roundRect(0, 0, width, TAB_HEIGHT, 12)
          .rect(0, TAB_HEIGHT - 12, width, 12)
          .fill(mine ? THEME.cream : THEME.zone),
        head,
        more,
      );
      add(node, x, bottom - TAB_HEIGHT, { kind: "turn", zone: "turn", label: `${title} ${hint}`.trim(), w: width, h: TAB_HEIGHT });
      tab = node;
    };

    /** The own area, dim while others play. */
    const ownAt = (narrow) => {
      const own = ownArea(ui, me, { width: W, narrow });
      if (!info.result && info.toMove !== me.seat) own.alpha = WAITING_ALPHA;
      return own;
    };

    const opponentAt = (player, x, y, s) => {
      if (info.toMove === player.seat) {
        light(x + (OPPONENT.width * s) / 2, y + (OPPONENT.height * s) / 2, OPPONENT.width * s * 1.5, OPPONENT.height * s * 2.6);
      }
      const node = opponent(ui, player);
      node.scale.set(s);
      add(node, x, y);
    };

    /** Shared piles and values, one under another. */
    const writtenOut = written(table.piles, table.values);
    const lines = (x, y, width) => {
      if (!writtenOut.length) return 0;
      const node = text(ui, writtenOut.join("\n"), { size: 16, color: THEME.quiet, wrap: width });
      add(node, x, y);
      return node.height;
    };

    let H = view.H;
    let spot = null;
    if (!view.narrow) {
      // Opponents on an arc: the outer ones a little lower.
      const n = others.length;
      const space = W - 2 * CORNER;
      const s = Math.min(1.05, (space - (n - 1) * 20) / Math.max(1, n * OPPONENT.width));
      const w = OPPONENT.width * s;
      others.forEach((player, i) => {
        const x = n === 1 ? (W - w) / 2 : n === 2 ? W * (i ? 0.73 : 0.27) - w / 2 : CORNER + (i * (space - w)) / (n - 1);
        const off = n > 2 ? Math.abs(i - (n - 1) / 2) / ((n - 1) / 2) : 0;
        opponentAt(player, x, 6 + off * 10, s);
      });

      const top = 162;
      const own = me ? ownAt(false) : null;
      const ownTop = own ? H - 4 - own.boxHeight * own.scale.y : H - 148;
      // Between the market and the own area: the moves of the others, then the turn tab.
      const noteHeight = 36;
      const rowCount = Math.max(1, rows.length);
      const gapY = 10;
      const gapX = 11;
      let cardH = Math.min(220, Math.floor((ownTop - noteHeight - TAB_HEIGHT - top - (rowCount - 1) * gapY) / rowCount));
      let cardW = Math.round(cardH / 1.4);
      const d = 88;
      const bankColumns = shared.length > 3 ? 2 : 1;
      const cell = d + 6 + BESIDE;
      const bankW = shared.length ? bankColumns * cell + (bankColumns - 1) * 24 : 0;
      const sideColumns = sideCards.length ? Math.ceil(sideCards.length / rowCount) : 0;
      const awardW = slots.length ? AWARD.width : 0;
      const widthOf = (cw) =>
        awardW + columns * (cw + gapX) - gapX + (sideColumns ? sideColumns * (cw + gapX) - gapX : 0) + bankW;
      const gaps = (awardW ? 1 : 0) + (sideColumns ? 1 : 0) + (bankW ? 1 : 0);
      if (widthOf(cardW) + gaps * 32 > W - 32) {
        const cards = columns + sideColumns;
        cardW = Math.floor((W - 32 - gaps * 32 - bankW - awardW - gapX * (cards - (sideColumns ? 2 : 1))) / cards);
        cardH = Math.round(cardW * 1.4);
      }
      const between = gaps ? clamp((W - widthOf(cardW)) / (gaps + 2), 32, 64) : 0;
      const total = widthOf(cardW) + gaps * between;
      let x = (W - total) / 2;

      if (awardW) {
        const step = Math.min(AWARD.height + 14, (ownTop - TAB_HEIGHT - top) / slots.length);
        const scale = Math.min(1, step / (AWARD.height + 6));
        awards.forEach((side) => zoneBox(side.name, x, top, awardW, slots.length * step));
        slots.forEach((slot, i) => awardAt(slot, x, top + i * step, scale));
        x += awardW + between;
      }

      if (sideColumns) {
        sides.forEach((side) => zoneBox(side.name, x, top, sideColumns * (cardW + gapX), rowCount * (cardH + gapY)));
        sideCards.forEach((card, i) =>
          marketCard(card, x + Math.floor(i / rowCount) * (cardW + gapX), top + (i % rowCount) * (cardH + gapY), cardW, cardH),
        );
        x += sideColumns * (cardW + gapX) - gapX + between;
      }
      const marketX = x;
      const marketW = columns * (cardW + gapX) - gapX;
      rowsAt(marketX, top, cardW, cardH, gapX, gapY);
      x += marketW + between;

      if (shared.length) {
        const lines = Math.ceil(shared.length / bankColumns);
        const step = Math.min(cardH + gapY, (ownTop - 86 - top) / lines);
        table.banks.forEach((bank) => zoneBox(bank.name, x, top, bankW, lines * step));
        shared.forEach((entry, i) =>
          bankStack(entry, x + d / 2 + (i % bankColumns) * (cell + 24), top + Math.floor(i / bankColumns) * step + step - d / 2 - 8, d),
        );
      }
      const actionsX = shared.length ? x + bankW / 2 : W / 2;
      // Above the place of the page's buttons.
      actions(actionsX, ownTop - 68);
      lines(16, ownTop - 30 - 20 * writtenOut.length, 240);
      notes(marketX, ownTop - TAB_HEIGHT - noteHeight / 2);

      if (own) {
        if (info.toMove === me.seat) light(W / 2, ownTop + (H - ownTop) / 2, W * 1.15, (H - ownTop) * 2.5);
        add(own, 0, ownTop);
        turnTab(marketX, ownTop);
        spot = { right: 24, bottom: ownTop - 6 };
      }
    } else {
      // Room for the menu button in the corner.
      let y = 48 / view.scale;
      // One opponent per row: two side by side would be too small to read.
      const s = Math.min(1.25, (W - 24) / OPPONENT.width);
      others.forEach((player, i) => opponentAt(player, (W - OPPONENT.width * s) / 2, y + i * (OPPONENT.height * s + 14), s));
      y += others.length * (OPPONENT.height * s + 14) + 8;

      const gap = 8;
      const cardW = Math.min(132, Math.floor((W - 24 - (columns - 1) * gap) / columns));
      const cardH = Math.round(cardW * 1.4);
      rowsAt((W - columns * (cardW + gap) + gap) / 2, y, cardW, cardH, gap, 10);
      y += rows.length * (cardH + 10) + 6;

      if (slots.length) {
        const x0 = (W - 2 * AWARD.width - 24) / 2;
        const step = AWARD.height + 12;
        awards.forEach((side) => zoneBox(side.name, x0, y, 2 * AWARD.width + 24, Math.ceil(slots.length / 2) * step));
        slots.forEach((slot, i) => awardAt(slot, x0 + (i % 2) * (AWARD.width + 24), y + Math.floor(i / 2) * step, 1));
        y += Math.ceil(slots.length / 2) * step + 6;
      }
      if (sideCards.length) {
        const per = Math.max(1, Math.floor((W - 16) / (cardW + gap)));
        const inRow = Math.min(per, sideCards.length);
        const x0 = (W - inRow * (cardW + gap) + gap) / 2;
        sides.forEach((side) => zoneBox(side.name, x0, y, inRow * (cardW + gap), cardH));
        sideCards.forEach((card, i) =>
          marketCard(card, x0 + (i % per) * (cardW + gap), y + Math.floor(i / per) * (cardH + 10), cardW, cardH),
        );
        y += Math.ceil(sideCards.length / per) * (cardH + 10) + 6;
      }
      if (shared.length) {
        const per = Math.min(6, shared.length);
        const step = (W - 16) / per;
        const d = Math.min(92, step - BESIDE - 10);
        const lines = Math.ceil(shared.length / per);
        table.banks.forEach((bank) => zoneBox(bank.name, 8, y, W - 16, lines * (d + 90)));
        shared.forEach((entry, i) =>
          bankStack(entry, 8 + (i % per) * step + (step - BESIDE - 6) / 2, y + Math.floor(i / per) * (d + 90) + d / 2 + 66, d),
        );
        y += lines * (d + 100);
      }
      y += 8 + lines(16, y, W - 32);
      actions(W / 2, y + 20);
      y += 48 * Math.max(1, Math.min(extra.length, MAX_EXTRA));
      for (const entry of state.recent.map(entryStrip)) {
        const s = Math.min(1, (W - 24) / entry.width);
        noteAt(entry, (W - entry.width * s) / 2, y + 16, s);
        y += 44;
      }
      if (me) {
        const own = ownAt(true);
        turnTab(16, y + 8 + TAB_HEIGHT);
        y += TAB_HEIGHT;
        if (info.toMove === me.seat) light(W / 2, y + 8 + own.boxHeight / 2, W * 1.5, own.boxHeight * 1.5);
        add(own, 0, y + 8);
        y += own.boxHeight + 16;
      }
      H = y;
    }

    for (const { node, meta } of registered) {
      const { w = 0, h = 0, ox = 0, oy = 0, ...rest } = meta;
      items.push({ ...rest, ...toRoot(node, ox, oy, w, h) });
    }

    if (live && info.result) {
      const banner = new Container();
      banner.eventMode = "none";
      const words = text(ui, info.status, {
        size: view.narrow ? 28 : 32,
        color: THEME.cream,
        anchor: [0.5, 0.5],
        wrap: Math.min(W - 80, 900),
        align: "center",
      });
      banner.addChild(
        new Graphics()
          .roundRect(-words.width / 2 - 30, -words.height / 2 - 18, words.width + 60, words.height + 36, 24)
          .fill({ color: "#14121a", alpha: 0.92 })
          .stroke({ color: THEME.quiet, width: 2 }),
        words,
      );
      const y = view.narrow ? Math.min(H - 80, view.height / view.scale / 2) : 450;
      add(banner, W / 2, y);
      items.push({ kind: "banner", zone: "banner", label: info.status, x: 0, y: y - 40, width: W, height: 80 });
    }

    for (const target of live ? state.latest : []) {
      const box = locate({ items }, target.zone, target.id, target.card);
      if (!box || box.kind === "zone" || box.kind === "player") continue;
      const ring = new Graphics();
      if (box.kind === "stack" || box.kind === "token") ring.circle(box.x + box.width / 2, box.y + box.height / 2, box.width / 2 + 5);
      else ring.roundRect(box.x - 4, box.y - 4, box.width + 8, box.height + 8, 12);
      ring.stroke({ color: THEME.cream, width: 3 });
      ring.eventMode = "none";
      root.addChild(ring);
    }

    if (live && state.details !== null) overlay(ui, root, items, view, H);
    if (live && state.popover) popover(ui, root, items, view, H);

    return { root, items, view, H, spot, lights, tab };
  }

  /** Everything one player owns, enlarged, over the table. */
  function overlay(ui, root, items, view, H) {
    const data = details(state.table, state.details);
    if (!data) return;
    const { W } = view;
    // Larger than the table, so that a click beside it closes too.
    const shade = new Graphics().rect(-W, -H, 3 * W, 3 * H).fill({ color: "#0b0910", alpha: 0.78 });
    clickable(shade, closeDetails).cursor = "default";
    root.addChild(shade);

    const cardW = 112;
    const cardH = Math.round(cardW * 1.4);
    const gap = 10;
    const pad = 24;
    const perRow = Math.max(1, Math.floor((Math.min(W - 16, 1300) - 2 * pad + gap) / (cardW + gap)));
    const widest = Math.max(0, ...data.sections.map((s) => Math.min(perRow, s.cards.length)));
    const width = Math.max(Math.min(560, W - 16), widest * (cardW + gap) - gap + 2 * pad);

    const panel = new Container();
    const found = [];
    const content = new Container();
    let y = pad;
    const line = (words, options, height) => {
      const node = text(ui, words, { wrap: width - 2 * pad, ...options });
      node.position.set(pad, y);
      content.addChild(node);
      y += Math.max(height, node.height + 6);
    };
    const who = data.me ? "Ty" : `Gracz ${data.seat + 1}${data.bot ? " (bot)" : ""}`;
    const score = data.score === undefined ? "" : ` · punkty: ${data.score}`;
    line(`${who}${score}`, { size: 30, color: THEME.cream }, 44);

    let x = pad;
    for (const { id, n } of data.tokens) {
      const disc = token(ui, id, 40);
      disc.position.set(x + 20, y + 20);
      const amount = text(ui, `×${n}`, { size: 20, anchor: [0, 0.5] });
      amount.position.set(x + 44, y + 20);
      content.addChild(disc, amount);
      found.push({ kind: "token", id, count: n, x, y, w: 40, h: 40 });
      x += 52 + amount.width + 16;
    }
    if (data.tokens.length) y += 52;
    const extra = written(data.counts, data.values);
    if (extra.length) line(extra.join("   "), { size: 16, color: THEME.quiet }, 24);

    for (const section of data.sections) {
      line(`${section.title} (${section.cards.length})`, { size: 20, color: THEME.quiet }, 30);
      section.cards.forEach((card, i) => {
        const cx = pad + (i % perRow) * (cardW + gap);
        const cy = y + Math.floor(i / perRow) * (cardH + gap);
        const face = cardFace(ui, { ...card, glow: false, dim: false }, cardW, cardH);
        face.position.set(cx, cy);
        content.addChild(face);
        found.push({ kind: "card", id: card.id, label: card.label, x: cx, y: cy, w: cardW, h: cardH });
      });
      y += Math.ceil(section.cards.length / perRow) * (cardH + gap) + 4;
    }
    const height = y + pad - 4;

    const back = new Graphics()
      .roundRect(0, 0, width, height, 18)
      .fill({ color: "#1b1725", alpha: 0.98 })
      .stroke({ color: THEME.quiet, width: 2 });
    // The panel swallows its own clicks: only the outside closes it.
    back.eventMode = "static";
    const close = button(ui, "✕", closeDetails, { primary: false, minWidth: 40 });
    close.position.set(width - pad - 12, pad + 12);
    panel.addChild(back, content, close);

    // All of it fits the part of the table the player is looking at.
    const seen = view.narrow ? view.height / view.scale : H;
    const centre = view.narrow ? host.scrollTop / view.scale + seen / 2 : H / 2;
    const scale = Math.min(1, (W - 16) / width, (seen - 16) / height);
    const left = (W - width * scale) / 2;
    const top = Math.max(8, centre - (height * scale) / 2);
    panel.scale.set(scale);
    panel.position.set(left, top);
    root.addChild(panel);

    found.push({ kind: "button", id: "✕", label: "Zamknij", playable: true, x: close.x - 20, y: close.y - 21, w: 40, h: 42 });
    found.push({ kind: "panel", id: data.seat, label: who, x: 0, y: 0, w: width, h: height });
    for (const { x: bx, y: by, w, h, ...item } of found) {
      items.push({ ...item, zone: "details", x: left + bx * scale, y: top + by * scale, width: w * scale, height: h * scale });
    }
  }

  /** A big copy of the clicked card with a button for each move it offers. */
  function popover(ui, root, items, view, H) {
    const { card, pile, moves } = state.popover;
    const { W } = view;
    const shade = new Graphics().rect(0, 0, W, H).fill({ color: "#0b0910", alpha: 0.72 });
    clickable(shade, closePopover).cursor = "default";
    root.addChild(shade);

    const width = 240;
    const height = 336;
    const verbs = moves.map((i) => verb(state.table.options[i]));
    const labels = new Set(verbs).size === verbs.length ? verbs : moves.map((i) => String(state.table.options[i].label));
    const total = height + 24 + (moves.length + 1) * 52;
    // On a tall table the box has to be where the player is looking.
    const centre = view.narrow ? (host.scrollTop + view.height / 2) / view.scale : H / 2;
    const top = clamp(centre - total / 2, 8, Math.max(8, H - total - 8));

    const face = card ? cardFace(ui, { ...card, glow: false, dim: false }, width, height) : deck(ui, pile, width, height);
    face.position.set((W - width) / 2, top);
    face.eventMode = "static";
    root.addChild(face);
    let at = top + height + 36;
    const push = (label, onTap, options) => {
      const node = button(ui, label, onTap, { minWidth: width, ...options });
      node.position.set(W / 2, at);
      root.addChild(node);
      items.push({
        kind: "button",
        zone: "popover",
        id: label,
        label,
        playable: true,
        x: W / 2 - node.boxWidth / 2,
        y: at - node.boxHeight / 2,
        width: node.boxWidth,
        height: node.boxHeight,
      });
      at += 52;
    };
    moves.forEach((index, i) => push(labels[i], () => play(index)));
    push("Anuluj", closePopover, { primary: false });
  }

  function draw() {
    if (gone || !state.table) return;
    const next = compose(state.table, true);
    const { view, H, root } = next;
    root.scale.set(view.scale);
    const height = view.narrow ? Math.max(view.height, H * view.scale) : view.height;
    app.renderer.resize(view.width, height);
    root.position.set(view.narrow ? 0 : (view.width - view.W * view.scale) / 2, view.narrow ? 0 : (view.height - H * view.scale) / 2);
    host.style.overflowY = view.narrow ? "auto" : "hidden";
    app.stage.removeChildren().forEach((old) => old.destroy({ children: true }));
    app.stage.addChild(root);
    shown = next;
    const { spot } = next;
    onLayout?.(
      spot && {
        // The canvas is centred in the window, so both are measured from its right and bottom.
        right: view.width - root.position.x - (view.W - spot.right) * view.scale,
        bottom: height - root.position.y - spot.bottom * view.scale,
      },
    );
  }

  // Redraws after the click that caused them: a piece must not be destroyed while it reports it.
  let drawing = false;
  const redraw = () => {
    if (drawing) return;
    drawing = true;
    queueMicrotask(() => {
      drawing = false;
      draw();
    });
  };

  function clear() {
    state.selection = { zone: null, ids: [] };
    redraw();
  }

  function onToken(bank, id) {
    if (state.busy) return;
    const ids = state.selection.zone === bank.name ? state.selection.ids : [];
    state.selection = { zone: bank.name, ids: toggle(ids, id, bank.moves) };
    redraw();
  }

  function onCard(card) {
    if (state.busy) return;
    state.popover = { card, moves: card.moves };
    redraw();
  }

  function onPlayer(seat) {
    if (state.busy) return;
    state.details = seat;
    state.popover = null;
    redraw();
  }

  function closeDetails() {
    state.details = null;
    redraw();
  }

  function onKey(event) {
    if (event.key !== "Escape" || (state.details === null && !state.popover)) return;
    state.details = null;
    state.popover = null;
    redraw();
  }
  window.addEventListener("keydown", onKey);

  function onDeck(pile) {
    if (state.busy) return;
    state.popover = { pile, moves: pile.moves };
    redraw();
  }

  function closePopover() {
    state.popover = null;
    redraw();
  }

  function play(index) {
    if (state.busy || index === undefined) return;
    state.busy = true;
    state.popover = null;
    state.selection = { zone: null, ids: [] };
    redraw();
    state.info.play(index);
  }

  /** The box of a zone or of one piece in it, as an event names them. */
  function locate(scene, zoneName, id, card) {
    if (typeof zoneName !== "string") return undefined;
    const { base, index } = parseZone(zoneName);
    const inZone = scene.items.filter((item) => {
      if (item.zone === zoneName) return true;
      const own = parseZone(item.zone);
      return sameZone(own.base, base) && own.index === index;
    });
    const exactly = id === null || id === undefined ? undefined : inZone.find((i) => i.kind !== "zone" && String(i.id) === String(id));
    const byColour = card?.accent === undefined ? undefined : inZone.find((i) => i.kind === "pile" && i.id === card.accent);
    return (
      exactly ??
      byColour ??
      inZone.find((i) => i.kind === "zone") ??
      inZone[0] ??
      scene.items.find((i) => i.kind === "player" && i.id === index)
    );
  }

  /** A copy of the piece that flies, at the size of the box it starts from. */
  function ghost(scene, table, event, id, box) {
    const ui = { symbols: table.symbols, pictures, resolution: dpr, register: () => {}, model: table };
    const node = new Container();
    const symbol = event.token ?? event.good;
    if (symbol !== undefined) {
      node.addChild(token(ui, symbol, clamp(Math.min(box.width, box.height), 32, 92)));
      return node;
    }
    const card = id === null ? undefined : (findCard(table, event, id) ?? findCard(state.table, event, id));
    const sample = scene.items.find((i) => i.kind === "deck");
    const width = sample?.width ?? 100;
    const height = sample?.height ?? 140;
    const back = () => {
      const deckNumber = parseZone(event.from).base === "deck" ? parseZone(event.from).index : undefined;
      const art = state.table.rows.find((r) => r.deck?.id === deckNumber)?.deck.art;
      return { hidden: true, art, cost: [] };
    };
    const face = cardFace(ui, card ? { ...card, glow: false, dim: false } : back(), width, height);
    face.position.set(-width / 2, -height / 2);
    node.addChild(face);
    return node;
  }

  /** One frame-driven movement; the timer covers a background tab, which gets no frames. */
  function tween(ms, step) {
    return new Promise((resolve) => {
      const start = performance.now();
      let over = false;
      const end = () => {
        if (over) return;
        over = true;
        resolve();
      };
      const tick = (now) => {
        if (over || gone) return end();
        const t = clamp((now - start) / ms, 0, 1);
        step(t);
        if (t < 1) requestAnimationFrame(tick);
        else end();
      };
      requestAnimationFrame(tick);
      setTimeout(end, ms + 300);
    });
  }

  async function fly(from, to, table, events) {
    const flights = [];
    for (const event of events) {
      if (event.type !== "move") continue;
      for (const id of pieces(event).slice(0, MAX_GHOSTS)) {
        const card = id === null ? undefined : (findCard(table, event, id) ?? findCard(state.table, event, id));
        const piece = event.token ?? event.good ?? id;
        const start = locate(from, event.from, piece, card);
        const end = locate(to, event.to, piece, card) ?? locate(from, event.to, piece, card);
        if (!start || !end) continue;
        const node = ghost(from, table, event, id, start);
        const a = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
        const b = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
        const shrink = event.token === undefined && event.good === undefined ? clamp(end.width / (start.width || 1), 0.3, 1.2) : 1;
        node.position.set(a.x, a.y);
        node.visible = false;
        from.root.addChild(node);
        const delay = flights.length * 90;
        flights.push(
          sleep(delay).then(() => {
            if (gone || node.destroyed) return;
            node.visible = true;
            return tween(FLIGHT_MS, (t) => {
              if (node.destroyed) return;
              const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
              node.position.set(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - Math.sin(Math.PI * t) * 40);
              node.scale.set(1 + (shrink - 1) * e);
            }).then(() => {
              if (!node.destroyed) node.destroy({ children: true });
            });
          }),
        );
      }
    }
    await Promise.all(flights);
  }

  /** The light comes on and the tab rises: the seat is to move. */
  function turnStarts() {
    if (reducedMotion() || document.hidden || !shown?.tab) return;
    const { lights, tab } = shown;
    const y = tab.position.y;
    tween(TURN_MS, (t) => {
      if (tab.destroyed) return;
      tab.position.y = y + (1 - t) * 14;
      for (const node of lights) node.alpha = t;
    });
  }

  const observer = new ResizeObserver(() => redraw());
  observer.observe(host);

  // For tests: what is on the canvas, in pixels of the page.
  window.__table = {
    snapshot() {
      if (!shown) return null;
      const box = app.canvas.getBoundingClientRect();
      const { x, y } = shown.root.position;
      const s = shown.view.scale;
      return {
        busy: state.busy,
        version: state.info?.version,
        items: shown.items
          .filter((i) => i.kind !== "zone")
          .map((i) => ({ ...i, x: box.left + x + i.x * s, y: box.top + y + i.y * s, width: i.width * s, height: i.height * s })),
      };
    },
  };

  return {
    /** Stops clicks while a move is on its way. */
    lock() {
      state.busy = true;
    },

    /** Flies the pieces of `moves` on the table as it was, before `table` is shown. */
    async animate(moves, table) {
      state.busy = true;
      // A redraw of the old highlight would remove the pieces in flight.
      clearTimeout(latestTimer);
      await pictures.prepare(table);
      if (gone || !shown || !state.table) return;
      state.popover = null;
      state.selection = { zone: null, ids: [] };
      state.latest = [];
      draw();
      // Pieces would fly across the enlarged view; it just updates instead.
      if (reducedMotion() || document.hidden || state.details !== null) return;
      const after = compose(table, false);
      for (const { events } of moves.slice(-ANIMATED_MOVES)) {
        if (gone || document.hidden) break;
        await fly(shown, after, table, events);
        await sleep(PAUSE_MS);
      }
      after.root.destroy({ children: true });
    },

    /** Draws `table`; `moves` are the ones it has not shown yet, `recent` the log entries to list. */
    async show(table, info, moves = [], recent = []) {
      await pictures.prepare(table);
      if (gone) return;
      const stale = state.info?.version !== info.version;
      const begins = Boolean(state.info) && state.info.toMove !== info.toMove && info.toMove === table.seat;
      state.info = info;
      state.busy = false;
      state.recent = recent;
      if (stale) {
        state.popover = null;
        state.selection = { zone: null, ids: [] };
      }
      if (moves.length) {
        state.latest = moves.at(-1).events.flatMap((e) =>
          e.type === "move"
            ? pieces(e).map((id) => ({ zone: e.to, id: e.token ?? e.good ?? id, card: findCard(table, e, id) }))
            : [],
        );
        clearTimeout(latestTimer);
        latestTimer = setTimeout(() => {
          state.latest = [];
          redraw();
        }, LATEST_MS);
      }
      state.table = table;
      draw();
      if (begins) turnStarts();
    },

    destroy() {
      gone = true;
      clearTimeout(latestTimer);
      observer.disconnect();
      window.removeEventListener("keydown", onKey);
      delete window.__table;
      app.destroy({ removeView: true }, { children: true });
      glow.destroy(true);
      pictures.destroy();
    },
  };

  function shortLabel(option) {
    const label = typeof option?.label === "string" ? option.label : "Ruch";
    return label.length <= 32 ? label : `${label.slice(0, 31)}…`;
  }
}
