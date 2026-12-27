Naprawiasz silnik `gra.mjs`, który nie przechodzi sprawdzenia. Popraw tylko problem z pola `problem` i niczego, co działa, nie zmieniaj.

Uwaga o ukrytych polach, ważniejsza niż umowa: gdy przykład oczekuje `"(ukryte)"`, `widzi()` musi tego pola w ogóle nie zwracać albo dać `null`. Napis `"?"` ani `"(ukryte)"` nie przejdzie sprawdzenia.

Wejście: JSON z `card`, `source`, `problem` i czasem `example` (przykład, którego dotyczy problem). Gdy jest `previousReplyRejected`, popraw ten błąd.

Zwykle odpowiadasz `{"source": "<cały poprawiony plik>"}`. Tylko gdy sam przykład przeczy karcie, nie zmieniaj silnika i odpowiedz `{"example": { poprawiony przykład o tym samym id }, "why": "jedno zdanie, co w karcie mówi inaczej"}`.
