// The drawing of one game: a module that draws the board with PixiJS inside the shared
// shell (screen/kit.js) and a set of SVG pictures. Before it is saved it draws a few
// positions in the isolated child, against a stand-in for PixiJS, so that a mistake goes
// back to the model and not to the player.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { engineSource, runIsolated } from "./check.js";

export interface Drawing {
  /** A few positions as the drawing module will get them, to write it from. */
  samples: unknown[];
  problems: string[];
}

export interface DrawingInput {
  engine: string;
  widok?: string;
  art?: string[];
}

export type Painter = (input: DrawingInput) => Promise<Drawing>;

const PROBE = `
const __stub = () => new Proxy(function () {}, {
  get: (t, k) => k === Symbol.toPrimitive ? () => 10 : k === Symbol.iterator ? function* () {} : k === "then" ? undefined : __stub(),
  set: () => true, apply: () => __stub(), construct: () => __stub(),
});
// Moves that lead to the very same position are one choice, as in the table itself.
function __distinct(g, s, me, list) {
  const found = new Map();
  for (const m of list) {
    const copy = kopia(s);
    try { g.zrob(copy, { [me]: m }, losZ(1)); } catch { return list; }
    const after = JSON.stringify(copy);
    if (!found.has(after)) found.set(after, m);
  }
  return [...found.values()];
}
function __probe(g, view, art) {
  const samples = [], problems = new Set();
  let clickable = 0, offered = 0, drawn = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const n = g.gracze[0] + (seed % (g.gracze[1] - g.gracze[0] + 1));
    const los = losZ(seed), s = nowa(g, { gracze: n }, los);
    for (let step = 0; step < 80 && !g.koniec(s); step++) {
      const toMove = g.kto(s), me = toMove[0];
      if (step % 7 === 0) {
        const moves = g.ruchy(s, me), seen = kopia(g.widzi(s, me));
        if (samples.length < 4 && (step === 0 || step >= 14)) samples.push({ me, players: n, numbers: s.liczby, round: s.runda, view: seen, moves: moves.slice(0, 25).map((m) => ({ move: m, name: g.nazwij ? g.nazwij(s, me, m) : "" })), movesInAll: moves.length });
        if (view) {
          const names = (x) => x;
          const k = {
            PIXI: __stub(), stage: __stub(), width: seed % 2 ? 1346 : 1900, height: seed % 2 ? 620 : 900, view: seen, me, numbers: s.liczby, round: s.runda, accent: "#7debff",
            players: s.strona.map((_, p) => ({ seat: p, name: "G" + p, side: seen.strona ? seen.strona[p] : "?", sideName: "x", color: "#ffffff", isMe: p === me, toMove: toMove.includes(p) })),
            moves, moveName: (m) => names(g.nazwij ? g.nazwij(s, me, m) : ""), narrowing: false, picked: [], confirm: () => {},
            add: (o) => o, group: () => __stub(), rect: () => __stub(), circle: () => __stub(), poly: () => __stub(), line: () => __stub(), hex: () => __stub(), text: () => __stub(),
            hexPoints: (cx, cy, r, flat) => Array.from({ length: 6 }, (_, i) => (Math.PI / 3) * i + (flat ? 0 : -Math.PI / 2)).flatMap((a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]),
            axial: (q, r, size) => ({ x: size * Math.sqrt(3) * (q + r / 2), y: size * 1.5 * r }),
            hasArt: (key) => art.includes(key),
            art: (key) => { if (!art.includes(key)) problems.add("brak obrazka o nazwie " + key); return __stub(); },
            key: (o) => o,
            click: (o, list, how) => { const wanted = (Array.isArray(list) ? list : [list]).filter((m) => k.moves.includes(m)); clickable += wanted.length; if (!wanted.length && list && [].concat(list).length) problems.add("k.click dostaje ruchy, których nie ma w k.moves (trzeba podać te same obiekty, nie kopie)"); if (wanted.length > 1) groups.push(wanted); if (k.narrowing && wanted.length && (wanted.length < k.moves.length || how?.id !== undefined)) told = true; return wanted.length > 0; },
          };
          offered += moves.length;
          const groups = [];
          let told = false;
          try { view.draw(k); drawn++; } catch (e) { problems.add("draw() rzuca błąd: " + e.message); }
          // A click with several different moves: the drawing must be able to tell them apart.
          const several = g.kto(s).length > 1 ? null : groups.map((list) => __distinct(g, s, me, list)).find((list) => list.length > 1);
          if (several) {
            k.narrowing = true;
            k.moves = several;
            k.confirm = () => { told = true; };
            try { view.draw(k); } catch (e) { problems.add("draw() w trybie wyboru rzuca błąd: " + e.message); }
            if (!told) problems.add("w trybie wyboru (k.narrowing) nic nie rozróżnia ruchów, np. " + several.slice(0, 3).map(k.moveName).join(" / ") + ": przypnij je do kart, pól po drodze albo innych rzeczy, które je różnią");
          }
        }
      }
      const moves = {};
      for (const p of g.kto(s)) moves[p] = los.jeden(g.ruchy(s, p));
      g.zrob(s, moves, los);
    }
  }
  if (view && drawn && offered > 3 && !clickable) problems.add("żadnego ruchu nie da się kliknąć na rysunku: użyj k.click na elementach planszy");
  return { samples, problems: [...problems].slice(0, 6) };
}`;

export function skillPainter(skillDir: string): Painter {
  return async ({ engine, widok, art = [] }) => {
    const shared = await readFile(join(skillDir, "scripts", "wspolne.mjs"), "utf8");
    if (widok && /\bimport\b\s*[({'"*\w]/.test(widok)) return { samples: [], problems: ["moduł rysujący nie może niczego importować"] };
    const module_ = widok
      ? `const __view = (() => { ${widok.trim().replace(/;$/, "").replace(/^export default /m, "const __module = ")};\nreturn __module({ PIXI: __stub() }); })();`
      : "const __view = null;";
    const program = [
      "(async () => {",
      '"use strict";',
      engineSource(shared, engine),
      PROBE,
      module_,
      `return JSON.stringify(__probe(__game, __view, ${JSON.stringify(art)}));`,
      "})()",
    ].join("\n");
    try {
      return JSON.parse(await runIsolated(program, 90_000)) as Drawing;
    } catch (error) {
      return { samples: [], problems: [`rysunek się nie uruchamia: ${(error as Error).message}`] };
    }
  };
}
