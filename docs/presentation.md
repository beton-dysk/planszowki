# Presentation files

A game's rules work with ids (`cinnabar`, card `17`). How the table looks is described
separately, in `web/present/<game id>.json`. The seat page draws the seat view with it
(see [The table](#the-table)). A game without a file, and every part of a view that the file
does not cover, is shown as a readable nested list.

The schema is `src/present/schema.ts`. The server answers 404 for a file that does not pass
it (the reason is logged), and the page then uses the list. Unknown fields are errors.

## Generated games

A generated game has no file: after it passes the gates, the model is asked for its
presentation (`prompts/presentation.md`, `src/generate/present.ts`). The reply must pass the
schema and fit seat views sampled from the sandbox (every zone key exists, with the shape its
type needs). A rejected reply is asked for once more; after that the game keeps the generic
view. It is stored with the game and served as `/present/g-<id>.json` once published.

`POST /api/generated/<id>/presentation` (generation password, body `{}` or
`{"provider": "..."}`) makes a new one for a passed game. It answers 202; read the game until
`presenting` is false. `presentationError` says when it failed; the old presentation stays.

## Safety

The file and the view may be written by a model, so:

- texts are plain words (1 to 60 characters, no `<`, `>` or control characters) and are only
  ever placed in text nodes and accessibility labels;
- colours are `#rrggbb`;
- icons are ids of the built-in SVG shapes: `circle`, `square`, `diamond`, `triangle`,
  `hexagon`, `star`, `drop`, `flame`, `leaf`, `crown`, `coin`;
- keys are identifiers (letters, digits, `_`, `-`; not `__proto__` and the like);
- art names are keys too: they only select an SVG file in `web/assets/<game id>/`;
- there is no way to give HTML, CSS, SVG paths or URLs.

## Top level

| Field | Meaning |
|---|---|
| `version` | `1` |
| `game` | game id |
| `symbols` | id → `{ name, color, icon, art?, wild? }`; names resources in tokens, costs and card accents. Their order here is the order of resources on every screen. `art` is a token picture, used in `tokens` zones instead of the icon. `wild: true` marks a token that pays for any other one; it is counted before an amount is marked as missing |
| `cards` | card style name → which keys of a card object show what |
| `labels` | optional, view key → Polish name, for the list of uncovered parts |
| `hide` | optional, view keys that are not shown |
| `zones` | the table, top to bottom |

## Card styles

`id` (required) is the key holding the card's id. A card whose id is `null` is face down.
Optional keys: `title` (text), `accent` (a symbol id: icon and border colour), `points`
(number), `cost` (object: symbol id → amount), `level` (`{ key, name, base? }`, shown as
"name value+base"), `art` (picture name, below).

## Art

Pictures are static files in `web/assets/<game id>/`. They are optional: without `art` the
page draws plain boxes and icons. Numbers and names are never part of a picture, they are
HTML text over it.

| File | Used for |
|---|---|
| `<symbol art>.svg` | a token of that symbol |
| `<card art>[-<accent>][-<level>].svg` | a card face; `accent` and `level` only when the card style has them |
| `<card art>-back-<level>.svg` | a face-down card or deck of that level |

A card whose accent or level is unknown gets no picture. Generated games have no picture
files, so `art` is removed from generated presentations.

## Penpot source

The gems art (Cech Witrażystów) is designed in Penpot, team `Claude`, project `planszowki`:
[Cech Witrażystów](https://penpot.osabosa.pl/?screen=workspace&team-id=0c43d87a-722c-8144-8009-2626a8278054&file-id=0c43d87a-722c-8144-8009-269e3526eca4&page-id=0c43d87a-722c-8144-8009-269e3527254f).

- Components: `Window card` (variants `Colour` × `Tier`), `Card back` (`Tier`), `Pigment token`
  (`Pigment`), `Patron card`, `Cost chip`. The `art` layer of each card and token is what
  is exported; the text and chips above it show how the page overlays its own.
- Library colours `Pigment/*` and `Surface/*`, typographies `Punkty`, `Tytuł`, `Koszt`, and
  token sets `pigment`, `surface`, `core` under the theme `Cech Witrażystów / Witraż`.
- Export: the `art` layer as SVG, reduced to one background `rect` and `path` elements (no
  scripts, styles, fonts or references); `test/present.test.ts` checks this and the size.

## Zones

Every zone has `type`, `key` (where its data is in the view) and `title`.

| `type` | Data | Extra fields |
|---|---|---|
| `value` | anything small, e.g. a score | `goal?` |
| `tokens` | object: symbol id → count | `hideZero?`, `click?`, `limit?`, `pair?` |
| `cards` | list of card objects | `card`, `click?`, `limit?` |
| `rows` | list of lists of card objects | `card`, `rowTitle`, `click?`, `counts?` (view key with one deck size per row), `deckClick?` |
| `piles` | list or object of counts | `click?` |
| `players` | list with one object per seat | `parts` (zones of the types above, keys relative to the player), `hide?` |

Data that does not have the expected shape is shown as a list. A missing key shows nothing.

`limit`, `pair` (1 to 64) and `goal` (1 to 1000) are hints that only change how the table
looks; the rules still decide what is allowed. A game without them shows none of the marks.

- `goal` on a player's first `value` (the score): the points that end the game. The score
  reads "11 z 15" and stands on a light plate when the player can reach the goal with the next
  move: with an award already waiting, or with a visible card they can pay for now (and an
  award it completes).
- `limit` on a player's `tokens`: the most tokens a player may hold. Nothing is shown until a
  player is within two of it; then "żetony 8 z 10" appears at that player.
- `limit` on a player's `cards` (the reserve): the number of card places the layout keeps.
- `pair` is accepted and not shown.

## Clicks

`click: { "fields": ["color", "colors"] }` connects an item to the legal moves in which one
of these fields equals the item's id or is a list containing it. The id is the symbol id for
tokens, the card's `id` for cards, the symbol id (object) or index (list) for piles, and the
row index for `deckClick`. Items with a matching move are highlighted. A click plays the
move when exactly one matches, and otherwise offers the matching moves. In a `players` zone
only the seat's own panel is clickable.

`click.glow` lists move types (the move's `type`): an item lights up only when one of its
moves has such a type, e.g. `["buy"]` for the cards a player can afford. Without it any move
lights the item.

All legal moves are also buttons in a list.

## The table

The seat page draws the table on a canvas with PixiJS (`web/table/`), served by the app as
`/vendor/pixi.js` from the installed package. The zone types decide where things go: `rows`
in the middle (with card levels, the highest on top), shared `cards` beside them, shared
`tokens` as stacks on the other side, `players` as the seat's own area below and the
opponents above. Of a player's zones, `cards` with a `click` is the reserve, `cards` whose
style has an `accent` are piles by colour, and other `cards` are awards.

A shared `cards` zone whose style has a `title` and a `cost` but no `accent`, of a kind that
players also hold as awards, is the list of awards on the left. Each award shows its points,
its name and one card-shaped piece per card it asks for, filled as far as the viewing seat
owns them. Awards are listed in the order of their ids; a taken one leaves its place empty.

| Module | What it holds |
|---|---|
| `model.js` | what is on the table and which moves each piece makes (no drawing) |
| `components.js` | token, token stack, count plate, card, card marker, deck, pile of cards, taken award and award row, score, notice, button |
| `seats.js` | own area and opponent |
| `scene.js` | layout for wide and narrow windows, clicks, flying pieces |
| `view.js` | the page around the canvas: the list of moves and the log |

**Empty is empty.** Nothing is drawn for a pile, a stack, a reserve place, an empty deck or a
cost that is not there; colours and areas still keep their places.

A cost on a card is drawn as symbol and number, always in the order of `symbols`. Cards with
an `accent` keep a fixed place for every resource that is not `wild` (up to six). What the
viewing seat still lacks (own cards per accent, own tokens, `wild` tokens) is shown while the
pointer is on the card. The accent colour (cyan) means only "you can do this now": a frame on
a card that lights up, and the button that plays a move. A deck is thicker by one edge for
every five cards left and shows the number left in its middle.

Every player's area has a frame. The player to move has a brighter frame and a soft light
behind it, and a tab on the own area says whose turn it is. The own area has one column per
resource (the order of `symbols`, `wild` ones last) with the pile of bought cards and the
token stack side by side on one baseline, then the taken awards and the reserve. An opponent
has the same columns, smaller, under the turn order number, name and score. Reserved cards
show their colour and points when the seat view has them (taken from the table) and their back
when it does not (taken blind).

Bots move one at a time on the server, `BOT_DELAY_MS` apart (1500 by default), so that each
move is seen. Earlier moves are in "Historia".

A move is made by clicking: tokens are lifted and then confirmed, a card or deck opens a
large copy with a button per move. A button is named by the start of the move's `label`
(up to the colon). If the browser cannot draw a canvas, the page shows the HTML table of
`web/render.js`.

`window.__table.snapshot()` lists the pieces on the canvas with their zone, id, count and
box in page pixels, for tests in a browser.
