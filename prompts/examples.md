Piszesz `przyklady.json` z karty gry, przed kodem silnika. Trzymaj się umowy i metody poniżej. Każda zasada z karty ma co najmniej jeden przykład, a każda liczba graniczna dwa: tuż przed granicą i na granicy. Pole `zasada` to nazwa zasady z karty. Używaj tylko pól stanu i ruchów opisanych w karcie. Przy wartościach, od których przykład zależy, ustaw je jawnie (`ustaw`, `liczby`), żeby nie zależał od losowania. Najwyżej 24 przykłady.

Wejście: JSON z `card`. Gdy jest `previousReplyRejected`, popraw ten błąd.

Odpowiedz tylko jednym obiektem JSON: `{"examples": [ ... ]}`.
