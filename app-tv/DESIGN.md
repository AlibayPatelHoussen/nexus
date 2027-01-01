# Nexus on television: the design

Drawn on 1920 × 1080, seen from three metres. The look is the web app's (iOS 26 / macOS 26 « Liquid Glass », Apple TV)
with what a Roku, an Android TV and the old browser of an LG can all draw: still pictures, gradients, round shapes, translucent capsules with a
bright edge. **No live blur**, and a panel that opens is opaque.

Font: Inter (SIL Open Font License). Icons: Lucide (ISC). Sizes below are pixels at 1920 × 1080, texts as
`size/line weight`.

## Colours

| | Sombre | Clair |
|---|---|---|
| background | `#1c1c1e` | `#f5f5f7` |
| surface | `#2c2c2e` | `#ffffff` |
| label / second label | `#f5f5f7` / `#b4b4ba` | `#1d1d1f` / `#5f5f65` |
| fill | `120,120,128 · 26 %` | `120,120,128 · 14 %` |
| plate (a channel, a card without a picture) | `#3a3a3d` | `#e3e3e8` |
| separator | `255 · 10 %` | `60,60,67 · 16 %` |
| focus ring (5 px) | `#ffffff` | `#0071e3` |
| focused button: background / text | `#ffffff` / `#111113` | `#0071e3` / `#ffffff` |
| red / green | `#ff6961` / `#30d158` | `#d70015` / `#34c759` |
| glass (rail) | `62,62,67 · 72 %`, top light `255 · 30 %`, rim `255 · 12 %` | `255 · 86 %`, rim `0 · 6 %` |
| open glass (menu, panels) | `#2c2c30` | `#ffffff` |
| icon at rest / behind the current one | `255 · 82 %` / `255 · 20 %` | `#3a3a3e` / `0 · 8 %` |

Capsules over a picture, in both: `255 · 18 %`, white text, top light 45 %, rim 20 %. « EN DIRECT » `#d70015`, heart
`#ff453a`, avatar `#5856d6`, logo `#0071e3`. The player and « Direct » are always dark.

**Auto** is light in the daytime and dark in the evening (the television's own clock); the choice stays on the television.

## Focus

One element has the focus and there is no doubt which: it grows, gets the 5 px ring and a shadow (still pictures: a soft
light on its top left corner too). A row keeps its place when it is left; a shelf slides under the focus. Back closes
the panel, the player, the title, then leads to the menu; from the menu it leaves the app.

With a pointer (LG's remote control, the browser of a Samsung), what is pointed at has the focus and a click presses it; the
page only moves with the wheel or the arrows.

## Pieces

| | |
|---|---|
| Rail (menu closed) | left 44, top 216, 88 × 648, padding 12, radius 44; items 64 × 64, gap 6, icon 30 |
| Menu open | left 44, top 54, 392 × 972, padding 28 / 20, radius 44; logo 56, « Nexus » 36 700; items 72 high, gap 8, text 29, icon 31, focus × 1.04; the page under a black veil .72 → .4; the account at the bottom (avatar 52, name 27) |
| Clock | right 80, top 56, 30 500 |
| Button | 72 high, padding 38, text 28 600, icon 27, focus × 1.07; round one 72, icon 31 |
| Shelf title | 32/40 700; what the title is 27/36 500 with the star 23; synopsis 28/39, three lines |
| Poster | 250 × 375, radius 20, gap 36, focus × 1.1 |
| Wide card (« Reprendre ») | 410 × 231, radius 22, gap 32, focus × 1.08; title 26/32 650, line 23/30, bar 6 |
| Channel | plate 320 × 180, radius 22, gap 34, logo 68 % × 58 % at most, focus × 1.08; name 26/32 600, line 23/30, heart 25 |
| Episode | 380 × 214, radius 22, gap 40, focus × 1.08; line 23/30, title 27/35 600; ✓ 42 when watched, picture at 72 % |
| Flag | 33 × 22, radius 4, 16 before the shelf's title |

## Screens

| | |
|---|---|
| [Accueil](maquettes/01-accueil.webp) | picture 1920 × 890 fading into the background; block left 184, bottom 374, width 840: « À la une », the title's logo (214 high at most), facts, synopsis, « Lecture », « + », « ⓘ »; dots right 80, bottom 402; « Reprendre » title 762, row 820. Right: the next title; Left: back over those gone past, then the menu |
| [Films](maquettes/02-films.webp), séries, animes, YouTube, Ma liste | the top follows the focused poster (picture 1500 × 844 on the right, title 76/84 750, text left 184 top 132); shelves: title 506, row 578, next title 1022 |
| [Menu](maquettes/03-menu.webp) | Recherche · Accueil · Films · Séries · Animes · YouTube · Ma liste · IPTV · Réglages |
| [Fiche](maquettes/04-fiche.webp) | text left 184 top 84; « Reprendre · S1, É4 », ✓ (Ma liste), « VF »; seasons 616 (56 high); episodes 716, opened on the one to watch; what is above fades when the page goes up |
| [Lecture](maquettes/05-lecture.webp) | titles bottom 236, picture of the moment 352 × 198 above the bar while one is chosen, bar left / right 96 bottom 192 (12 high, knob 32), times under it, « Langue et sous-titres », « Épisodes », « Épisode suivant ». Left / Right (10 s, faster when held) and ⏪ ⏩ (30 s) only choose the moment, « OK pour y aller » (26/34) 18 after it; « OK » goes there, Back leaves it, and so do the buttons or 10 s without a key, the film going on meanwhile. Only the ↺ of a Roku goes back (10 s) at once, as in every app there |
| [Langue](maquettes/06-langue.webp) | panel right 54, 620 wide, options 72 high; « Gardé pour tous les épisodes de la série. » The bar and the titles leave meanwhile; the subtitles stay, next to it (326 to the left) |
| [IPTV](maquettes/07-iptv.webp) | title 34, « Catégories », « Pays »; shelves 144 / 506 / 854; « Récemment regardées », « Favoris », one per priority country with its flag |
| [Direct](maquettes/08-direct.webp) | « EN DIRECT », line, name 64/74, the next channels in a row (256 × 144) to go from one to the next without leaving, heart, « Toutes les chaînes ». Hidden, any arrow brings it all back, « OK » changes; only the keys made for it (CH + / CH −: Android TV, LG / Samsung) change at once |
| [Recherche](maquettes/09-recherche.webp) | the app's own keyboard a–z 0–9 (keys 86 × 80, six a line), the remote's microphone too; « Films et séries », « Chaînes » as one types; the empty field says what the account can look for |
| [Réglages](maquettes/10-reglages.webp) | Auto / Clair / Sombre (cards 440 × 248), the account, « Se déconnecter », version; on an LG or a Samsung « Changer d'adresse » before it |
| [Connexion](maquettes/11-connexion.webp) | the code (tiles 108 × 138), the QR code (420), « Changer d'adresse » |
| [Clair](maquettes/12-clair.webp) | the same, light: blue ring and blue focused button |

## Pictures of the mock-ups

Titles, synopses and channels are made up. The photographs are in the public domain (CC0), from the wallpapers of Ubuntu
Budgie: Daria Lisovtsova, Aatlas, Peter Heeling, Tim Allen, Travis Soule, Bryant Stiven Salazar Aguirre, Alex Klopcic,
Jacob Vlijm, Mitul Shah, Didier Baertschiger, Pitchanok, Brodie Vissers, Matthias Ripp, Annie Spratt, Eberhard
Grossgasteiger, Monika Murren, Pasquale Vitiello, Jared Erondu.
