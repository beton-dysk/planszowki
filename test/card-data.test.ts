import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../src/core/csv.js";
import { CARDS, COLORS, parseCards, parsePatrons, PATRONS } from "../src/games/gems/rules.js";

/** The set as it was written in the rules before it moved to CSV. */
const rotate = (amounts: number[], shift: number) =>
  Object.fromEntries(amounts.flatMap((n, i) => (n ? [[COLORS[(i + shift) % 5]!, n]] : [])));
const PATTERNS: [number, number[]][][] = [
  [
    [0, [0, 1, 1, 1, 0]],
    [0, [0, 0, 2, 0, 1]],
    [0, [0, 2, 0, 0, 2]],
    [0, [0, 0, 0, 3, 0]],
    [0, [1, 2, 0, 1, 0]],
    [0, [0, 1, 2, 0, 2]],
    [1, [0, 0, 0, 0, 4]],
  ],
  [
    [1, [2, 3, 0, 2, 0]],
    [1, [0, 2, 2, 0, 3]],
    [2, [0, 0, 4, 2, 1]],
    [2, [0, 0, 0, 5, 0]],
    [3, [6, 0, 0, 0, 0]],
  ],
  [
    [3, [0, 3, 3, 4, 3]],
    [4, [3, 0, 0, 6, 3]],
    [5, [3, 0, 0, 7, 0]],
  ],
];

test("CARDS and PATRONS are the same as before the move to CSV", () => {
  const cards = PATTERNS.flatMap((patterns, tier) =>
    patterns.flatMap(([points, amounts]) => COLORS.map((bonus, shift) => ({ tier, bonus, points, cost: rotate(amounts, shift) }))),
  );
  assert.deepEqual(CARDS, cards);
  const pairs = ["Burmistrz Lubomir", "Kasztelanka Dobrawa", "Opat Cyprian", "Kupcowa Halszka", "Rektor Bonawentura"];
  const triples = ["Księżna Jadwiga", "Hetman Przecław", "Aptekarka Rozalia", "Kronikarz Gaweł", "Armatorka Świętosława"];
  assert.deepEqual(PATRONS, [
    ...pairs.map((name, shift) => ({ name, points: 3, need: rotate([4, 0, 4, 0, 0], shift) })),
    ...triples.map((name, shift) => ({ name, points: 3, need: rotate([3, 3, 0, 2, 0], shift) })),
  ]);
});

const HEADER = "numer,poziom,kolor,punkty,cynober,lazuryt,malachit,ochra,sadza";
const cards = (...rows: string[]) => () => parseCards([HEADER, ...rows].join("\n"));
const good = "1,1,cynober,0,,1,,,";

test("a broken card file fails with the row number", () => {
  assert.throws(cards(good, "2,1,róż,0,,1,,,"), /row 3: unknown colour "róż"/);
  assert.throws(cards(good, "2,1,sadza,0,,x,,,"), /row 3: "lazuryt" is not a number/);
  assert.throws(cards(good, "2,1,sadza,0,-1,,,,"), /row 3: "cynober" is not a number/);
  assert.throws(cards(good, "2,1,sadza,,,,,,"), /row 3: "punkty" is not a number/);
  assert.throws(cards(good, "2,4,sadza,0,,,,,"), /row 3: "poziom" must be 1 to 3/);
  assert.throws(cards(good, good), /row 3: duplicate numer "1"/);
  assert.throws(cards(good, ",1,sadza,0,,,,,"), /row 3: "numer" is empty/);
  assert.throws(cards(good, "2,1,sadza,0"), /row 3: 4 cells/);
  assert.throws(cards(good, '2,1,"sadza,0,,,,,'), /row 3: a quote is not closed/);
  assert.throws(cards(), /row 2: the set is empty/);
  assert.throws(() => parseCards(""), /row 1: column "numer" is missing/);
  assert.throws(() => parseCards(`${HEADER},zloto\n${good},1`), /row 1: unknown column "zloto"/);
});

test("a patron file needs names and five rows", () => {
  const header = "numer,nazwa,punkty,cynober,lazuryt,malachit,ochra,sadza";
  const rows = [1, 2, 3, 4, 5].map((n) => `${n},Opat ${n},3,4,,,,`);
  assert.equal(parsePatrons([header, ...rows].join("\n")).length, 5);
  assert.throws(() => parsePatrons([header, ...rows.slice(1)].join("\n")), /row 5: at least 5 patrons/);
  assert.throws(() => parsePatrons([header, ...rows, "6,,3,4,,,,"].join("\n")), /row 7: "nazwa" is empty/);
});

test("spreadsheet exports are read: BOM, semicolons, CRLF, quotes and empty rows", () => {
  const rows = parseCsv('\uFEFFnumer;nazwa\r\n1;"Opat; ""Cyprian"""\r\n;\r\n2;x\r\n', ["numer", "nazwa"]);
  assert.deepEqual(rows, [
    { row: 2, cells: { numer: "1", nazwa: 'Opat; "Cyprian"' } },
    { row: 4, cells: { numer: "2", nazwa: "x" } },
  ]);
});
