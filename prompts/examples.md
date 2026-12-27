Piszesz `przyklady.json` z karty gry, przed kodem silnika. Trzymaj się umowy i metody poniżej. Każda zasada z karty ma co najmniej jeden przykład, a każda liczba graniczna dwa: tuż przed granicą i na granicy. Pole `zasada` to nazwa zasady z karty. Używaj tylko pól stanu i ruchów opisanych w karcie. Przy wartościach, od których przykład zależy, ustaw je jawnie (`ustaw`, `liczby`), żeby nie zależał od losowania. Pola `kto`, `ruchy` i `gracz` są sprawdzane na stanie po `ustaw`, a przed ruchami z `zrob`; to, kto rusza potem, sprawdzaj w `oczekuj`. Najwyżej 24 przykłady.

Uwaga o ukrytych polach, ważniejsza niż umowa: gdy przykład oczekuje `"(ukryte)"`, `widzi()` musi tego pola w ogóle nie zwracać albo dać `null`. Napis `"?"` ani `"(ukryte)"` nie przejdzie sprawdzenia.

Wejście: JSON z `card`. Gdy jest `previousReplyRejected`, popraw ten błąd.

Odpowiedz tylko jednym obiektem JSON: `{"examples": [ ... ]}`.
