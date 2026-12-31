# What the television apps ask Nexus

Every answer is `{ success: true, data }` or `{ success: false, error, code? }`; `error` is a French sentence to show as it
is. Code: `backend/src/routes/tvAuth.ts`, `backend/src/routes/tv.ts`, `backend/src/services/tv/`; tests:
`backend/tests/integration/tv-login.test.ts`, `tv-app.test.ts`, `tv-live.test.ts`, `tv-install.test.ts`, `tv-android.test.ts`, `tv-web.test.ts`.

A television's session may only call `/api/tv…`, `/api/auth/(me|stream-token|refresh|logout)`,
`/api/files/(stream|subtitle|trickplay/sheet)`, `/api/files/transcode/<id>…` and `/api/iptv/play/…` (`TV_PATHS`,
`middleware/auth.ts`): anything else is a 403 `TV_SESSION`.

## Signing in

| | |
|---|---|
| `POST /api/auth/tv/code` `{ platform: 'roku'\|'android'\|'web', name, model, app, address }` (`web`: LG and Samsung) | 201 `{ code: '47K29P', deviceCode, expiresIn: 600, interval: 3, page, qr }`. `code` is shown as « 47K-29P »; `deviceCode` is the television's secret, never shown; `qr` is a PNG (base64) of `page`, on its white plate with round corners; `address` is the one typed on the television (used when the server does not know its public one) |
| `POST /api/auth/tv/poll` `{ deviceCode }`, every `interval` seconds | `{ status: 'waiting' }`, `'refused'` or `'expired'` (ask another code), or `{ status: 'ok', accessToken, refreshToken, user }`, once. The secret also in the header `X-Nexus-Device`: enough by itself. `expired` says `why`: `unknown`, or `missing` when the question held no secret |
| `POST /api/auth/refresh` `{ refreshToken }` | `{ accessToken }`: 15 minutes; the refresh token stays the same. A 401 means signed out: back to the code. Any other failure (no network, 429, 5xx) does not |
| `POST /api/auth/logout` `{ refreshToken }` | « Se déconnecter » |

A code that comes to nothing before its 10 minutes is never replaced at once: another is asked later and later (5 s, then up to
60 s), since Nexus stops answering whoever asks for codes in a loop (20 in a minute, for one address, until that minute is over).

The names above that have capitals (`deviceCode`, `refreshToken`, `episodeId`, `tsHevc`) are read without them too
(`middleware/tvNames.ts`).

Requests carry `Authorization: Bearer <accessToken>`. On a 401 the app refreshes once and tries again. Pictures
(`/api/images/…`) need no session. Videos and channels carry their own `token=` in the addresses Nexus gives.

## Screens

`POST /api/tv/start` `{ app, build, caps }` when the app opens →
`{ user: { name, initial }, menu: [{ id, label }], home, search, addresses, update }` (`addresses`, `build`, `update`: « The app
itself » below; `search`: what the search field says while it is empty, what this account can look for). `caps` says what the
television plays: `{ containers, video, audio, height, tsHevc, tracks }`, out of `mp4 mkv webm ts avi` · `h264 hevc hevc10 vp8 vp9 vp910 av1 av110 mpeg2
mpeg4` · `aac aac6 mp3 mp2 ac3 eac3 dts truehd opus vorbis flac pcm`. Every television plays at least mp4, h264, aac, mp3
in 1080p. `tracks: false`: it cannot choose among the sound tracks of a file, Nexus then sends the right one alone. Menu: `recherche accueil films series animes youtube liste iptv reglages`, only what the account has and is not empty.

`GET /api/tv/page/<accueil|films|series|animes|youtube|liste|iptv>` →
`{ style: 'home'|'browse'|'iptv', title, hero: [card], shelves, filters, empty }`

- shelf: `{ id, title, flag?, style: 'poster'|'wide'|'video'|'channel', items: [card], more? }`. `more` is the query of
  `/api/tv/list`: the shelf ends with « Tout voir ».
- card: `{ id, act: 'title'|'play'|'channel'|'list', type, title, sub, facts, rating, overview, poster, wide, back, logo,
  progress, episodeId }` (`progress` 0 to 1; in `hero`, also `favorite`); channel: `{ id, act: 'channel', type: 'channel', title, sub, logo, status, favorite }`.
- `filters`: `[{ id, label, options: [{ label, note, flag?, more }] }]` (« Catégories », « Pays »).
- `empty`: `{ title, message }`, else null.

| | |
|---|---|
| `GET /api/tv/list?of=films\|series\|animes\|youtube\|iptv&genre=&country=&category=&page=` | `{ id, title, sub, style, items, total, next }`, 60 a page |
| `GET /api/tv/search?q=` | `{ shelves, empty }` |
| `GET /api/tv/title/<id>` | `{ card (and full: the whole synopsis), favorite, play: { label, sub, episodeId, progress }\|null, restart, versions: { label, title, options: [{ id, label, note, on }], hint }\|null, tabs: [{ id, label }], tab, episodes: [{ id, line, title, still, watched, progress }], focus (the episode to look at first), shelves }` |
| `GET /api/tv/title/<id>/episodes?tab=` or `?around=<episode id>` | `{ tabs, tab, episodes }`: another season (long ones are cut in pieces of 50), or the one that holds an episode (the list over the player) |
| `POST /api/tv/title/<id>/choose` `{ choose }` | another version or language of the title; the page is then read again |
| `POST /api/tv/favorite` `{ id, on, channel?: true }` | « Ma liste », a channel's heart |

## Playing a video

`POST /api/tv/play` `{ id, episodeId?, restart?, position?, choose?, version?, key?, failed?, why? }` →

```
{ key, same, mode: 'direct'|'remux'|'transcode', url, format, position, offset, duration, conversion, status, over,
  title, audio: { index, langs, count } | null, version, panel: [{ title, items: [{ id, label, note, on }] }], hint, cues,
  previews: { ready, interval, count, width, height, url } , previewsUrl,
  next: { episodeId, label } | null, save: { id, episodeId }, art: { back, logo } }
```

- The moment of the film is `offset` + the player's position; start at `position`.
- `conversion` set (a file being converted): ask `status` (`{ ready, done, failed, percent }`) every second until
  `ready`, then give `url` to the player. Leaving: `DELETE /api/files/transcode/<conversion>?token=…`.
- `audio`: the sound track to turn on in the file, the one of number `index` among its `count`; when the television counts them
  otherwise, the first in one of `langs` (`ja`, `jpn`). Null: nothing to choose.
- The language panel is `panel`; an option is sent back as `choose` with the current `version`, `key` and `position`. The
  answer `same: true` means that only the subtitles changed: the video goes on.
- `cues` (`GET`): `[[from, to, text], …]` in seconds of the film, one at a time, drawn by the app. Null: no subtitles.
- `previews`: pictures of the moment while jumping, `url` + the number of the picture; not ready: ask `previewsUrl` later.
- An error before the first picture: ask again with `failed: [mode]`. In the middle: ask again at the current position.
  `why`: what the player of the television says of it, written in Nexus' log (the same for a channel).
- `POST /api/tv/progress` `{ id, episodeId, position, duration }` every 10 seconds, on pause and on leaving.
- 422 `CANNOT_PLAY`: nothing works for this file; show the sentence.

## Playing a channel

`POST /api/tv/live` `{ id, tried?, from?, why? }` → `{ id, title, logo, favorite, sub, tried, converted, format: 'hls', url, now, next, row }`.
`from` is the shelf or the list the channel was opened from: `row` then holds its neighbours (first call only). When the
stream does not play, the app sends back `tried` as it got it, and Nexus gives the next one; once a picture was shown, it
starts again with `tried: []`. Finding a stream that works can take a minute: the app waits up to 100 seconds. Errors: 502
`CHANNEL_DOWN`, 503 `CONVERT_BUSY`. `now` / `next`: `{ title, start, end }` in seconds since 1970.

## The app itself

`GET /api/health` (no session) → `{ status: 'ok', startedAt, iptvUrl, … }`: this is how an app knows a Nexus. `addresses` (at `start`, and
in the app Nexus gives) are all of this one's, the home one first (`http://<server>:3001`), then the one on the internet: the app
keeps them, uses the first that answers, and goes on with another when a question gets no answer.

The Roku app is `roku/` in a .zip, without `dev/`, plus `nexus.json` `{ addresses, build }`: nothing to type on the television.
The Android one is the .apk built by GitHub from `android/`, plus the same `assets/nexus.json`, signed by this Nexus
(`android/README.md`). `build` is drawn from the files; sent back at `start`, it makes `update: true` when this Nexus has another one.

| | |
|---|---|
| `GET /api/tv/app/roku?token=` | that .zip, to put on a Roku by hand |
| `GET /api/tv/app/rokus` (admins) | the Rokus of the server's network: `[{ id, name, model, state: 'ready'\|'off'\|'away', app: 'current'\|'old'\|null }]`; `off`: its developer mode is not on; `app`: what Nexus put there |
| `POST /api/tv/app/install` `{ id }` or `{ host }`, `password?` (admins) | Nexus sends it to the television's own installer → `{ name }`. The password chosen on the television is kept (sealed): asked once |
| `POST /api/tv/app/update` `{ ip }` (the television itself) | the same, for the one that asks; its app closes and opens again |
| `GET /api/tv/app/android` (the television itself, or `?token=`) | the .apk, which the app puts in place of itself |
| `POST /api/tv/app/link` (the phone) | `{ address: 'nexus.exemple.fr/tv/482915', expiresIn: 3600 }`: typed on a television without the app, it gives the .apk, without a session |
| `GET /api/tv/app/web` (the phone) | `{ public: 'nexus.exemple.fr' \| null, home: '192.168.1.20:3001' \| null }`: what is typed in « Media Station X » on an LG or a Samsung |

The app of the LG and Samsung is a page, `/tele/`, opened by « Media Station X » which reads `/msx/start.json`, then
`/msx/nexus.json` at each start (`web/README.md`). Its `build` is written in the page; `update: true`: it loads itself again, once.

Errors are 422: `ANDROID_NOT_READY` (GitHub is still building this version), `ROKU_PASSWORD`, `ROKU_OFF` (developer mode), `ROKU_CHECK` (it wants to check its own updates first),
`ROKU_UNREACHABLE`, `ROKU_REFUSED`, `ROKU_UNKNOWN` (no Roku there).

## Pictures

`/api/images/…&shape=`: `poster` 300 × 450, `wide` 480 × 270, `episode` 440 × 248 (WebP, corners already round), `back` 1280 × 720,
`hero` 1920 × 1080 (JPEG), `logo` 840 × 214 and `channel` 256 × 124 at most (transparent). The addresses change with the
picture: the televisions keep them. Flags: `/api/images/flag/<fr>` (PNG 72 × 48).
