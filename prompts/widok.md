Rysujesz planszę jednej gry w PixiJS. Człowiek ma widzieć stół do gry, a nie formularz: miejsca, pionki, kafelki, karty i żetony jako przedmioty, które leżą, rosną i znikają.

Wejście: JSON z `card` (zasady), `engine` (gra.mjs), `samples` (przykładowe stany: `view` to wszystko, co widzi gracz `me`, i jego ruchy), czasem `widok` i `art` (obecny rysunek i nazwy obrazków), `correction` (co właścicielowi nie pasuje) i `problems` (błędy z próbnego rysowania). Gdy jest `previousReplyRejected`, popraw ten błąd.

Odpowiedz tylko jednym obiektem JSON: `{"widok": "<cały moduł>", "grafika": {"nazwa": "<svg>...</svg>"}}`. Przy poprawce możesz w `grafika` podać tylko obrazki zmienione i nowe.

## Moduł

```js
export default ({ PIXI }) => ({
  background: '#1b1622',
  draw(k) { /* rysuje całą planszę od zera; wołane po każdym ruchu i przy zmianie rozmiaru */ },
});
```

Niczego nie importuje. Bez `Math.random`, `Date`, animacji i pamięci między wywołaniami.

## `k`

- `k.width`, `k.height`: rozmiar planszy (zwykle ok. 1340 × 620, licz wszystko od nich; nic nie może wyjść poza i nic nie może się nakładać).
- `k.view`, `k.me`, `k.numbers`, `k.round`, `k.players` (`{seat, name, side, sideName, color, isMe, toMove}`; `name` patrzącego gracza to już „Ty”, niczego nie dopisuj; strona może być ukryta, wtedy bierz tylko to, co jest w `view`).
- `k.moves`: ruchy gracza `me`, gdy ma wybierać, inaczej pusta lista. `k.moveName(m)`.
- `k.click(obiekt, ruchy)`: klik w obiekt wykonuje ruch; kilka ruchów włącza tryb wyboru (niżej). Podawaj te same obiekty, które są w `k.moves` (filtruj `k.moves`, nie buduj kopii). Każdy ruch, który ma miejsce na planszy, przypnij do tego miejsca: polem, kartą albo pionkiem, którego dotyczy. Ruchy bez miejsca (np. „pas”) zostaw, rama da im przyciski. Rama sama obrysuje klikalne obiekty; przy sześciokątach i innych kształtach narysuj własne podświetlenie kolorem `k.accent` i podaj `{outline: false}` jako trzeci argument.
- Tryb wyboru. Gdy jedno kliknięcie ma kilka różnych ruchów (dwie drogi na to samo pole, wybór, którą kartę oddać albo czym zapłacić, obrót kafelka), rama nie pokazuje listy, tylko woła `draw` jeszcze raz: `k.narrowing` jest `true`, a `k.moves` to tylko te ruchy. Gracz ma je rozróżnić, klikając na planszy. Przypnij wtedy `k.click` do rzeczy, które je różnią: pól po drodze, kart do oddania lub zapłaty w ręce, strzałek albo obróconych kafelków narysowanych przy celu. Obiekt rozróżnia, gdy dostaje część tych ruchów, nie wszystkie. Dla kilku takich samych rzeczy (dwie karty o tej samej nazwie) podaj trzeci argument `{ id: 'Maczeta#2' }`: po kliknięciu trafia do `k.picked`, narysuj tę rzecz jako wybraną i licz, ile już wybrano. Gdy wybrane rzeczy dokładnie pasują do jednego ruchu, a są też ruchy dłuższe (odrzuć jedną albo dwie karty), wywołaj `k.confirm(ruch)`: rama doda przycisk. Poza trybem wyboru nie przypinaj niczego dodatkowego.
- Rysowanie, każde zwraca obiekt PixiJS i przyjmuje opcjonalnie rodzica: `k.rect(x,y,w,h,{fill,stroke,width,radius,alpha})`, `k.circle(x,y,r,styl)`, `k.poly([x1,y1,...],styl)`, `k.hex(cx,cy,r,{...styl, flat})`, `k.line([x1,y1,...],{stroke,width})`, `k.text(tekst,x,y,{size,color,bold,align:'center'|'right',middle,wrap})`, `k.group(x,y)`, `k.art(nazwa,cx,cy,rozmiar)`.
- `k.axial(q, r, size)` → `{x, y}` środka heksa (czubek u góry); `k.hexPoints(cx,cy,r,flat)`.
- `k.key(obiekt, "id")`: obiekt o tym samym id przesunie się płynnie ze starego miejsca, a nowy wskoczy. Użyj dla pionków, kładzionych kafelków i dobieranych kart. Obiekt musi mieć pozycję w `x, y` (np. grupa albo `k.art`).

Kolory jako `'#rrggbb'`. Do kliknięcia całego elementu złóż go w grupę i kliknij grupę.

## Obrazki

4–12 plików SVG ze świata gry: pionki, symbole zasobów, teren, postacie. Każdy z `viewBox="0 0 64 64"`, płaskie kształty, 2–5 kolorów, czytelne przy 40 px, bez tekstu, gradientów i odwołań na zewnątrz. Nazwy: małe litery, cyfry, `_`. Właściciel może je potem poprawić w Penpot.

## Jak ma wyglądać

- Postacie, stworki, symbole i styl są własne. Nie rysuj postaci, znaków ani charakterystycznego wyglądu z istniejących gier, filmów i bajek, także gdy karta albo opis je przywołują.
- Środek i większość ekranu to świat gry: mapa, plansza, stół. Liczby i panele graczy są na brzegach i małe.
- Nastrój bierze się ze świata gry: tło, faktura z prostych kształtów, kolory, obrazki. Dwie różne gry mają wyglądać zupełnie inaczej, także układem.
- Każda rzecz ma stałe miejsce. Zasób to kolor i obrazek. Ilość do kilku sztuk rysuj sztukami, większą obrazkiem i liczbą. Puste nic nie rysuje.
- Widać: czyja tura, co mogę kliknąć, co się liczy do wygranej i ile brakuje, co zostało do końca.
- Tekstu jak najmniej, co najmniej 13 px, po polsku, z kontrastem co najmniej 4,5:1. Kolor `k.accent` znaczy tylko „możesz to teraz zrobić”.
