Piszesz silnik `gra.mjs` według umowy poniżej, tak żeby robił dokładnie to, co karta, i spełniał przykłady. Plik zaczyna się od `export default ({ dziala, zaszlo }) => {` i niczego nie importuje. Nie używaj `Math.random`, `Date`, `eval` ani zmiennych poza stanem. Przy ukrytych informacjach napisz `losuj`, a przy ukrytych rolach także `pasuje`. Napisz `pokaz`, `nazwij` i `opowiedz`, bo z nich korzysta stół, na którym gra człowiek. `pokaz` zwraca listę bloków `{t?, opis?, <jeden rodzaj>}` w dokładnie takich kształtach:
`liczby: {"Runda": 1}`, `pasek: [3, 10]`, `karty: ["2", "5"]`, `lista: ["zdanie"]`,
`siatka: {"kol": 6, "pola": [{"n": 0, "tlo": false, "znaki": [["kopalnia @1", 1]]}]}` (pola po kolei wierszami; drugi element znaku to kolor 0, 1 albo 2),
`gracze: [{"g": 0, "pola": {"złoto": 3}}]`.

Uwaga o ukrytych polach, ważniejsza niż umowa: gdy przykład oczekuje `"(ukryte)"`, `widzi()` musi tego pola w ogóle nie zwracać albo dać `null`. Napis `"?"` ani `"(ukryte)"` nie przejdzie sprawdzenia.

Wejście: JSON z `card` i `examples`. Gdy jest `previousReplyRejected`, popraw ten błąd.

Odpowiedz tylko jednym obiektem JSON: `{"source": "<cały plik gra.mjs>"}`.

Gdy liczba wybiera wariant (np. kształt mapy), dodaj obok `liczby` pole `opcje: { klucz: ["nazwa dla 0", "nazwa dla 1"] }`: stół pokaże listę nazw zamiast pola na liczbę.
