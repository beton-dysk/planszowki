# Card data

A game can keep its card set in CSV files next to its rules. The gems game has two:

- `src/games/gems/cards.csv`: the windows (cards),
- `src/games/gems/patrons.csv`: the patrons.

Column names are lower case, without Polish diacritics, with `_` instead of spaces, so they can be used as layer names by the Penpot plugin "Karty z pliku" (`ops/karty-csv` in the stacks repository).

## Format

- UTF-8, the first row is the header. Columns may be in any order, but all of the listed ones must be there and no others.
- Cells are separated by commas, or by semicolons if the header has one (spreadsheet exports). A cell with the separator, a quote or a line break goes in `"quotes"`; a quote inside is written `""`.
- Empty rows are skipped.
- One row is one card. **The order of the rows gives the card ids**, so moving or removing a row changes them. Add new cards at the end.

## cards.csv

| Column | Value |
|---|---|
| `numer` | unique id of the card |
| `poziom` | level: `1`, `2` or `3` |
| `kolor` | colour of the permanent discount: `cynober`, `lazuryt`, `malachit`, `ochra` or `sadza` |
| `punkty` | points, a whole number (`0` if none) |
| `cynober`, `lazuryt`, `malachit`, `ochra`, `sadza` | cost in this pigment; empty = 0 |

## patrons.csv

| Column | Value |
|---|---|
| `numer` | unique id of the patron |
| `nazwa` | name shown to the players |
| `punkty` | points |
| `cynober`, `lazuryt`, `malachit`, `ochra`, `sadza` | windows of this colour that the patron asks for; empty = 0 |

At least 5 patrons are needed.

## Errors

A bad file stops the game from loading, with the row number as a spreadsheet shows it (the header is row 1): an unknown colour or column, a value that is not a non-negative whole number, an empty or repeated `numer`, a wrong number of cells, or an empty set.

## In the code

- `src/core/csv.ts` is the reusable reader. It takes text, so the text can come from any place.
- The rules turn the text into cards (`parseCards`, `parsePatrons` in gems).
- The sandbox has no file system. `npm run build` runs `scripts/embed-csv.ts`, which writes each `<name>.csv` of a game as a module `<name>.csv.js` in `dist/`. The rules import it, and the sandbox bundle includes it. A changed CSV needs a new build.
- The gates accept one self-contained source. `test/game-source.ts` shows how to put the reader and the CSV texts into the rules for them.
