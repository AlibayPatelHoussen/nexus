# Nexus on LG and Samsung

A page of Nexus made for their remote control, `/tele/`: TypeScript, drawn with Preact, videos by the television's own player
or by hls.js. For the LG of 2016 and after (webOS 3), the Samsung of 2018 and after (Tizen 4). The look is
[`../DESIGN.md`](../DESIGN.md), what it asks Nexus [`../API.md`](../API.md), the same as the Roku and Android apps.

## Opening it

LG and Samsung only install the apps of their own stores. One of these, **Media Station X** (free,
`msx.benzac.de`), opens any page whose address is typed in it: that is how Nexus gets there without being on a store.
*Réglages › Télévision › Installer l'app sur une télévision… › LG/Samsung TV* shows what to do: install it, *Settings ›
Start Parameter › Setup*, type the address of Nexus (padlock closed over the internet, open at home), « Yes ». From then on,
opening Media Station X opens Nexus. Its icon and its name are the ones on the television's menu.

| It asks Nexus (`backend/src/services/tv/web.ts`) | |
|---|---|
| `GET /msx/start.json` | once, for the address typed: where to look at each start. It keeps nothing else |
| `GET /msx/nexus.json` | at each start: « open `/tele/?msx` now » |
| `POST /msx/stay` | asked by the page itself before going back there (« Changer d'adresse », shown because of `?msx`): this television's next `nexus.json` opens nothing, it only shows « Ouvrir Nexus » and « Changer d'adresse » |

Samsung no longer lets an app be updated on its televisions of before 2022: their store keeps an older Media Station X, or
none. Then their own browser does: the address of Nexus leads a television to `/tele/` by itself (`/?web` for the usual
interface). It does on an LG too.

The page is built by each server when it updates itself (`scripts/deploy.sh`). Its version is written in it (`data-build`)
and said at `start`: a television with an older one loads the page again, there is nothing to update.

## What is where (`src/`)

| | |
|---|---|
| `main.tsx`, `app.tsx`, `screen.ts`, `key.ts` | Its start, the pages over each other, the menu, the keys of the remote control |
| `television.ts` | LG or Samsung, of which year, and what only their systems do: leave, keep the screen on, their keys |
| `old.ts`, `trouble.ts` | What the oldest ones lack; the errors, sent to Nexus' log |
| `net/` | Everything asked to Nexus: session, answers (`model.ts`), what the television keeps |
| `player/` | `video.ts` (the player), `caps.ts` (what this television plays) |
| `screens/`, `parts/` | One per screen; cards, shelves, buttons, keyboard, side panel, player bar, subtitles… |
| `ui/` | Sizes (the page is 1920 × 1080 on every television), texts, icons, the pointer, drawing again |
| `../tools/` | The build: styles and script put in what an old television reads |

As in the Android app, a page or a piece is a plain object: it gets the keys (`press`), keeps what is looked at, draws itself.
The browser's own focus is not used.

## Written for old browsers

A television keeps for life the browser it was sold with: Chromium 38 in an LG of 2016, 56 in a Samsung of 2018, 120 in
those of 2025. So the build makes one ordinary script in the language of 2009 (Babel, `tools/televisions.ts`) and styles
without `var()`, `grid` nor `gap`:

- colours are written `ink(label)`, `ink(bg, .86)`, and come out twice, Sombre then Clair (`tools/css.ts`);
- sizes are the pixels of `DESIGN.md`, and follow the television's own (`rem`);
- a word of the language or of the browser younger than that needs a line in `old.ts`, or another way.

Tried in the real Chrome 34, 49 and 65 of the time. The LG of 2014 and 2015 have another engine, an older WebKit, that could
not be tried (Nexus' WebP pictures probably do not show there): they are left out.

## Without a television

```bash
npm run dev --workspace=app-tv/web                 # http://localhost:5174/tele/, the arrows for a remote control (NEXUS=http://… : towards another one)
npm test --workspace=app-tv/web                    # and lint, typecheck
npm run build --workspace=app-tv/web               # dist/, given by Nexus at /tele/
bash e2e/setup.sh
node app-tv/web/dev/television.mjs lg /tmp/tele    # every screen in pictures, dark then light (or samsung; 1280x720)
```

`dev/television.mjs` is an LG or a Samsung on this computer: their name and their keys, in Chromium. « LG / Samsung app » in
`e2e/run.mjs` drives it, from Media Station X's two files to « Se déconnecter ». `dev/icons.mjs` writes `src/ui/lucide.ts` from
the Android app's icons. The fonts are those of the Roku app, made lighter:

```bash
pyftsubset app-tv/roku/fonts/InterDisplay-Bold.otf --unicodes='*' --layout-features='*' --flavor=woff2 --output-file=app-tv/web/src/fonts/InterDisplay-Bold.woff2
```

Media Station X runs in a computer's browser too (`http://msx.benzac.de/`, by http for a Nexus at home): the whole way can be
followed there. Not yet tried on a real LG or Samsung: their remote controls and their players are what remains to be seen.

## What a television does its own way

- **What it plays**: asked, an LG and a Samsung say no to films they do read (MKV, Dolby sound). They are known by their year
  (`caps.ts`, with what Jellyfin's own client has learnt); DTS, TrueHD and FLAC are never announced, some leave them out
  without a word.
- **Several sound tracks in a file**: only the LG from 2018 and the Samsung of 2020 to 2023 let a page choose. The others say so
  (`tracks: false`) and Nexus sends the one asked, alone.
- **Channels** go to the television's own player first, which reads more (MPEG-2, HEVC), then to hls.js when nothing came
  after 12 s, then Nexus is asked for another stream. A film being converted: hls.js first, the other way round on an LG of before 2018.
- **One decoder**: always the same `<video>`, under the page.
- **LG's remote control is a pointer**, and Samsung's browser moves one with the arrows: what is pointed at gets the focus, a
  click presses it, the wheel goes up and down. Pointing never moves the page.
- **Samsung** only gives its media keys to a page that asks for them (`prepare`).
- **« Retour »** is a key in Media Station X, the browser's own « previous page » elsewhere: the page stands twice in the history, and
  takes « previous page » as the key.
- **At home, by http**: `/tele/` has its own rules (`routes/tvWeb.ts`), without the ones that send a browser to https.
