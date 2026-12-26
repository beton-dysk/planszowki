// Small CSV reader for card data. It takes text, not a file, so that the source can be anything.
// Pure (no imports): it runs in the sandbox as part of a game.

/** One data row. `row` is its number in a spreadsheet: the header is row 1. */
export interface CsvRow {
  row: number;
  cells: Record<string, string>;
}

/** Splits into records. Quoted cells may hold the delimiter, line breaks and `""` for a quote. */
function records(text: string, delimiter: string): string[][] {
  const out: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === delimiter) {
      record.push(cell);
      cell = "";
    } else if (c === "\n") {
      out.push([...record, cell]);
      record = [];
      cell = "";
    } else if (c !== "\r") cell += c;
  }
  if (quoted) throw new Error(`row ${out.length + 1}: a quote is not closed`);
  if (cell || record.length) out.push([...record, cell]);
  return out;
}

/**
 * Reads a CSV with exactly the given columns, in any order, and a unique `numer` column.
 * Cells are separated by commas, or by semicolons if the header has one. Empty rows are skipped.
 */
export function parseCsv(text: string, columns: readonly string[]): CsvRow[] {
  const body = text.replace(/^\uFEFF/, "");
  const delimiter = body.split("\n", 1)[0]!.includes(";") ? ";" : ",";
  const [header = [], ...lines] = records(body, delimiter);
  const names = header.map((name) => name.trim());
  for (const name of columns) if (!names.includes(name)) throw new Error(`row 1: column "${name}" is missing`);
  names.forEach((name, i) => {
    if (!columns.includes(name)) throw new Error(`row 1: unknown column "${name}"`);
    if (names.indexOf(name) !== i) throw new Error(`row 1: column "${name}" is repeated`);
  });

  const seen = new Set<string>();
  const rows: CsvRow[] = [];
  lines.forEach((line, i) => {
    const row = i + 2;
    const values = line.map((v) => v.trim());
    if (values.every((v) => !v)) return;
    if (values.length !== names.length) throw new Error(`row ${row}: ${values.length} cells, the header has ${names.length}`);
    const cells = Object.fromEntries(names.map((name, c) => [name, values[c]!]));
    const numer = cells.numer!;
    if (!numer) throw new Error(`row ${row}: "numer" is empty`);
    if (seen.has(numer)) throw new Error(`row ${row}: duplicate numer "${numer}"`);
    seen.add(numer);
    rows.push({ row, cells });
  });
  if (!rows.length) throw new Error("row 2: the set is empty");
  return rows;
}

/** A cell that holds a non-negative whole number. An empty cell gives `empty`, if set. */
export function csvNumber({ row, cells }: CsvRow, column: string, empty?: number): number {
  const value = cells[column]!;
  if (!value && empty !== undefined) return empty;
  if (!/^\d{1,6}$/.test(value)) throw new Error(`row ${row}: "${column}" is not a number: "${value}"`);
  return Number(value);
}
