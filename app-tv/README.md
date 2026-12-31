# Nexus on television

Three apps for the living room: **Roku TV**, **Android TV / Google TV** and **LG / Samsung**. They hold the media that can be watched
(films, séries, animes, YouTube, « Ma liste »), the **IPTV**, and a small settings screen: appearance (Auto / Clair /
Sombre) and « Se déconnecter ». Nothing else of Nexus: no terminal, files, services, downloads nor Jarvis. Scans are
left out: nobody reads a page from the sofa.

![Accueil](maquettes/01-accueil.webp)

| | |
|---|---|
| [`maquettes/`](maquettes) | The twelve screens approved by the owner (1920 × 1080) |
| [`DESIGN.md`](DESIGN.md) | Colours, sizes, behaviour with a remote control, credits of the pictures |
| [`API.md`](API.md) | What the apps ask Nexus, and what it answers |
| [`roku/`](roku/README.md) | The Roku app (BrightScript / SceneGraph) |
| [`android/`](android/README.md) | The Google TV / Android TV app (Kotlin, Compose, Media3) |
| [`web/`](web/README.md) | The LG / Samsung app (a page: TypeScript, Preact, hls.js) |

## How it is made

A Roku only runs its own BrightScript apps, an Android TV its own ones, an LG and a Samsung pages of the web, so there are
three. To keep them the same without writing everything three times, **Nexus prepares the screens** (`/api/tv`, `backend/src/services/tv/`): the menu, the
shelves, every text (« S1, É4 · 24 min restantes »), the pictures already cut and rounded at the right size, the address
to play. The apps draw them and play the video. A new shelf or a new text comes with an update of Nexus, not of the apps.

- **Signing in**: the television shows six characters and a QR code; the phone, where Nexus is already open, accepts
  (*Réglages › Télévision*, or the page the QR code opens). No password is ever typed on a remote control. The session
  only opens `/api/tv`, the videos and the channels, even for an admin's account; it lasts as long as the television is
  used (180 days without), and ends from *Réglages › Télévision* or « Se déconnecter ».
- **Videos** are played as they are when the television reads them (each one says what it can decode when it opens),
  else converted by the server, as in the browser. Position, « vu », language and subtitles are the account's: what is
  started on the television goes on on the phone.
- **Where Nexus is**: written in the app when Nexus gives it, then said again each time it opens: the home address first
  (the videos stay on the home network), else the one on the internet. The app changes from one to the other by itself.
- **Subtitles** are drawn by the apps from Nexus' own list, the same on every television.

## Steps

| | | |
|---|---|---|
| 1 | This folder: screens, explanations, plan | done |
| 2 | The server: sign-in by code, sessions, videos for each television, pages | done |
| 3 | The phone: *Réglages › Télévision* and the QR code's page | done |
| 4 | The Roku app | done |
| 5 | The Google TV / Android TV app | done |
| 6 | Installation and updates from Nexus | done |
| 7 | The LG / Samsung app | done |
| 8 | Tests on the owner's televisions | |

## Good to know

- None of them is on a store, nor will be: Nexus gives them itself.
- **Roku**: outside its store, an app is installed by the « developer mode » of the television, one such app at a time: a key
  sequence on its remote control, then Nexus does the rest (*Réglages › Télévision › Installer l'app sur une télévision… ›
  Roku*, which shows the steps). A new version is said by the app and put with one button, *Réglages › Mettre à jour*.
- **Google TV / Android TV**: the television takes the app itself, with « Downloader » (Play Store) and a short address shown
  by the phone (*Réglages › Télévision*); its next versions, from its own settings. Google plans to ask that apps come from a
  verified developer (first countries in 2026, the others from 2027; `adb` keeps working).
- **LG / Samsung**: these only install the apps of their own stores. One of them, « Media Station X » (free), opens Nexus once
  its address was typed there, at each start then (*Réglages › Télévision* shows the steps); the television's own browser
  does too. Always the version of the server: nothing to update.
- The television needs an address of Nexus it can reach: the https one, or `http://<server>:3001` on the home network.
