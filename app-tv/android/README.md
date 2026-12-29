# Nexus on Google TV and Android TV

Kotlin, drawn with Compose, videos by Media3 (Google's player). From Android 7. The look is [`../DESIGN.md`](../DESIGN.md),
what it asks Nexus [`../API.md`](../API.md), the same as the Roku app.

## Installing it

On the television, « Downloader » (Play Store), then the address shown by *Réglages › Télévision › Installer l'app sur une
télévision… › Google TV*: it serves for an hour. The first time, the television asks to allow « Downloader » to install apps.
Then the app says itself when there is another version: *Réglages › Mettre à jour*. The first time, it leads to the page of the
television where « Nexus » is allowed in its turn, and goes on when one comes back; since Android 12 nothing more is asked.

GitHub builds the app when its files change (`.github/workflows/ci.yml`, « Google TV App ») and keeps it, unsigned, in the
release `tv-android`, under the name of these very files (their Git tree). Each Nexus takes the one of its own version, writes
its addresses in it and signs it with a key only it has (`backend/src/services/tv/android.ts`, `apk.ts`): an app installed
from one Nexus is updated by that one only. The app is on no store, Google Play included, and will not be (the owner's
choice); the file of the release, which anyone can take like the code, holds neither an address nor an account.

## What is where (`app/src/main/kotlin/app/nexus/tv/`)

| | |
|---|---|
| `App`, `Screen`, `Key` | The pages over each other, the menu, the clock, the keys of the remote control |
| `MainActivity`, `Update` | What only Android can do: keys, Back, the voice, putting another version in place |
| `net/` | Everything asked to Nexus: addresses, session, answers (`Model`), Nexus found on the home network |
| `player/` | `Video` (what a page asks of a player), `Exo` (Media3), `Caps` (what this television decodes) |
| `screens/` | One per screen |
| `parts/` | Cards, shelves, grid, buttons, keyboard, side panel, player bar, subtitles… |
| `ui/` | Colours, texts, icons, moves, pictures. Sizes are the pixels of `DESIGN.md`: the page is 1920 × 1080 on every television |
| `dev/` | The tools below; not in the app |

A page or a piece is a plain object: it gets the keys (`press`), keeps what is looked at, draws itself. No focus of
Compose, so a key does the same thing in a test as on a television.

## Without a television

Java 21 and the Android SDK (`ANDROID_HOME`):

```bash
cd app-tv/android
./gradlew lintRelease testDebugUnitTest assembleRelease   # the language, the tests (the whole app with a made-up Nexus), the app
bash dev/television.sh start                              # an Android TV on this computer
TV_ANDROID_APK=$PWD/app/build/outputs/apk/release/app-release-unsigned.apk bash ../../e2e/setup.sh
node dev/television.mjs /tmp/television                   # installed as Nexus gives it, connected, a film, a channel, its update; pictures
```

Without `/dev/kvm` that television is very slow: take an older one (`TV_IMAGE='system-images;android-28;android-tv;x86'`) and
let the script wait longer (`SLOW=4`).

`dev/icons.mjs` writes `ui/Lucide.kt`, `dev/pictures.mjs` the banner and the icons.

## What a television does its own way

- Its launcher only shows apps with a banner (`drawable-…/banner.png`) and `LEANBACK_LAUNCHER`.
- `versionCode` never moves: Android then takes any version signed by the same key, an older one too (Nexus gone back).
- A held key comes again every 50 ms: moves are paced (`MainActivity.PACE`).
- A film converted while it plays looks like a live channel: the app says where to start, even at the beginning.
- Only pictures decoded by a chip are announced to Nexus: the processor of a television is too slow for the others.
