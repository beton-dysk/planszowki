# Design examples: corrections from the owner

Each correction of the table is kept here as an example, so that it is not made twice. Read
this file before changing the table, and add to it after every new correction. The method
behind the format: understand the rule of the game, how a quantity behaves over time, the
question a player asks, how to show it, and how to check it.

The reasons below are a reading of the correction, not the owner's words. Ask when a reason
matters for a decision and is in doubt.

## E1. No boxes around zones

- **Situation.** The bank, the patrons, the players and the market are separate areas.
- **Reflex.** Draw a bordered panel around each, like blocks of a web page.
- **What it misses.** Frames compete with the pieces and make a table look like a blog. Then a
  frame can no longer say anything.
- **Decision.** Zones are separated by spacing only. Only the player to move gets a light (see E6).
- **Principle.** Spacing groups; a highlight is kept for what it means.
- **Also applies to.** Any new area: history, awards, reserve.

## E2. One screen, pictures instead of names

- **Situation.** A desktop landscape window, checked at 1920×1080 and 1366×768.
- **Reflex.** Let the page scroll, or add the name of a resource under its picture.
- **What it misses.** A table is seen at once. A resource already has a colour, a symbol and a
  fixed place; a name adds text to read and no information.
- **Decision.** Everything fits one screen. No resource names appear anywhere on the table.
- **Principle.** Do not add a label where shape, colour and place already say it.
- **Also applies to.** The log, tooltips, buttons.

## E3. Own cards are piles, opponents look like the own area

- **Situation.** A player owns bought cards and tokens; opponents own them too.
- **Reflex.** Draw own bought cards as full faces, and opponents as a row of numbers.
- **What it misses.** Bought cards only tell a colour and how many. An opponent is read by the
  same shapes as oneself, so a different notation makes comparing hard.
- **Decision.** Own bought cards stay plain coloured piles. Opponents show real token stacks
  and fanned cards, laid out like the own area.
- **Principle.** The same kind of quantity has one notation at every seat.
- **Also applies to.** Reserve, awards, the enlarged view of a player.

## E4. One piece, one component

- **Situation.** A card, a token or a pile appears in several places.
- **Reflex.** Draw it again for each place, adjusted a little.
- **What it misses.** The copies drift apart, and the same thing stops looking the same.
- **Decision.** There is one card, one token and one pile in `web/table/components.js`; places
  only choose the size.
- **Principle.** A shape means the same thing everywhere.
- **Also applies to.** Costs, the deck, the flying copies, the log.

## E5. The table is generic

- **Situation.** The first game shown is gems, and other games are generated.
- **Reflex.** Write its resources, limits and goals into the drawing code.
- **What it misses.** The next game has other rules and no such things.
- **Decision.** The presentation file and the seat view drive the table. Optional hints (a wild
  token, a limit, a pair threshold, a score goal) are declared in the file; a game without
  them must still look right. A new hint goes into `src/present/schema.ts` and
  [presentation.md](presentation.md).
- **Principle.** Game knowledge is data, not code.
- **Also applies to.** Order of resources, the number of cost places on a card.

## E6. A light for the player to move

- **Situation.** Zones hold the market, the bank and the players; one of the players is to move.
  This corrects E1: zones may be delimited.
- **Reflex.** Frame the active area with an outline, or forbid every area because of E1.
- **What it misses.** What was rejected is a single column of boxes, not zones as such. An
  outline is one more frame, and a small sign in a corner does not change how the screen looks.
- **Decision.** Areas may delimit a zone, with implied boundaries preferred over drawn ones.
  Turn and ownership are a soft light on the background behind the player to move, which fades
  into the plain table when it is not their turn. No outlines. The own area dims on the turns
  of others, and a tab on its edge nearest the table says whose turn it is.
- **Principle.** A state of the whole game changes the whole screen.
- **Also applies to.** Any "whose is it" signal: a shared choice, the winner, a passed player.

## E7. Less on the screen

- **Situation.** A redesign followed the design method closely: recap of bot moves, places for
  everything that is not there yet, limit dots, "x2" marks, dark plates under missing costs.
- **Reflex.** Every quantity, limit and event gets its own mark.
- **What it misses.** The goal is simplicity. The marks bury the pieces a player decides on.
  This corrects E3 (limits as empty places) and E6 (no outlines, a dimmed own area).
- **Decision.** For every element ask which decision gets worse without it; if none, remove it.
  Empty is empty. A limit appears only when it is near. What is missing for a card shows on
  hover. Players have frames. Bots play one after another at a human pace. Nothing new is added
  without asking. The owner's words outrank the method.
- **Principle.** Show what a decision needs, when it needs it.
- **Also applies to.** Every game and every screen.

## Fixed constraints

- Code, comments and docs are English; text shown to players is Polish.
- The tests and the `window.__table.snapshot()` hook keep working.
