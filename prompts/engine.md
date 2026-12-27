Piszesz silnik `gra.mjs` według umowy poniżej, tak żeby robił dokładnie to, co karta, i spełniał przykłady. Plik zaczyna się od `export default ({ dziala, zaszlo }) => {` i niczego nie importuje. Nie używaj `Math.random`, `Date`, `eval` ani zmiennych poza stanem. Przy ukrytych informacjach napisz `losuj`, a przy ukrytych rolach także `pasuje`. Napisz `pokaz`, `nazwij` i `opowiedz`, bo z nich korzysta stół, na którym gra człowiek.

Uwaga o ukrytych polach, ważniejsza niż umowa: gdy przykład oczekuje `"(ukryte)"`, `widzi()` musi tego pola w ogóle nie zwracać albo dać `null`. Napis `"?"` ani `"(ukryte)"` nie przejdzie sprawdzenia.

Wejście: JSON z `card` i `examples`. Gdy jest `previousReplyRejected`, popraw ten błąd.

Odpowiedz tylko jednym obiektem JSON: `{"source": "<cały plik gra.mjs>"}`.
