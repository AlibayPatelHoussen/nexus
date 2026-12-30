# Nexus on a Roku

BrightScript and SceneGraph, for Roku TVs and players, drawn in 1920 × 1080. The look is
[`../DESIGN.md`](../DESIGN.md), what it asks Nexus [`../API.md`](../API.md).

## Installing it

From the phone, as an admin, on the network of the television: *Réglages › Télévision › Installer l'app sur une télévision… › Roku*.
Nexus finds the Rokus, shows what to do on the television, sends the app, then asks for the code the television shows.

By hand (another network, a « user » account): the same sheet gives the .zip; open `http://<the Roku's address>` in a
browser, account `rokudev`, and the password chosen on the television.

The developer mode, once per television: **Home × 3, Up × 2, Right, Left, Right, Left, Right**, then « Enable installer and
restart », accept, choose a password. A Roku holds one app installed this way at a time.

## What is where

| | |
|---|---|
| `components/App` | The menu, the screens over each other, the appearance, the clock, the session |
| `components/Api` | Everything asked to Nexus, on its own thread: addresses, session, answers turned into rows of cards |
| `components/Finder` | Looks for Nexus on the home network, when no address is known |
| `components/screens/` | One per screen; all have `params`, `go`, `enter`, `leave` (`Screen.xml`) |
| `components/parts/` | Cards, shelves, grid, buttons, keyboard, side panel, player bar, subtitles… |
| `source/` | What they share: `ui` (nodes, texts, moves), `theme`, `ask`, `cards`, `video`, `television` (what it can play) |
| `images/`, `fonts/` | Made by `dev/art.mjs` (round corners, rings, shadows, icons); Inter Display |
| `dev/` | The tools below; not in the app |

## Without a television

```bash
cd app-tv/roku/dev && npm ci
npm run check        # the language and its style (CI)
npm run sim          # the app on a simulator, towards the test Nexus of e2e/setup.sh; keys and pictures: the head of sim.mjs
```

`npm run e2e` drives the app on that simulator from the code to « Se déconnecter » (« Roku app » in `e2e/run.mjs`).

## What a Roku does its own way

- It keeps the names of `{ name: … }` and of `a.name = …` in small letters: Nexus reads what is sent whatever the capitals
  (`backend/src/middleware/tvNames.ts`, every name with one). The simulator is made to do the same (`AS_ON_ROKU`, `dev/sim.mjs`).
- A field that holds a node is told again, its observers called, each time a field of that node changes. The app handed its
  `Request` over as it was: each answer, written in it, had it asked again, and a real television asked for codes without end until
  Nexus refused them all, though the simulator did not. So a question travels inside `{ question: }` (`source/ask.brs`) and is
  asked once, whatever is heard again (`taken`, `Api.brs`). The simulator now does the same (`AS_ON_ROKU`, `dev/sim.mjs`).
- What is sent goes to the thread as text (`ask`), the secrets never leave that thread (`written`, `Api.brs`), and a code that does
  not hold is asked again later and later (`another`, `Connect.brs`). The screen then says in small what happened (the app's
  version, Roku's, the last answer): a photo of it is enough to understand.
- A real television drew a text of two lines on a single one: `words` (`source/ui.brs`) sets `width`, `wrap`, `maxLines`, then
  `lineSpacing`, one by one, and that space is a whole number of pixels.
- The row of a `RowList` that has the focus is cut at its own height, the simulator's too (`AS_ON_ROKU`): the shadow of a card ends
  before it (`end`, `dev/art.mjs`), else its edge shows as a line, above all in the light look.
- A search by `id` goes into the components inside: animated nodes get an id of their own (`glide`, `source/ui.brs`).
- Numbers over 32 bits lose their last digits: hours are sent in seconds.
- `focusable` false on a component means that it never takes the focus back from its children.
- A stream being converted looks like a live one: the app says where to start, even at the beginning.
- No blur, no colour emoji: glass is a plain translucent shape, flags are pictures.
- A rounded picture is a picture already cut round by Nexus.
