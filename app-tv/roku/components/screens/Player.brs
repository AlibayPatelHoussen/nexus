sub init()
  put(m.top, "Rectangle", { width: 1920, height: 1080, color: "0x000000FF" })
  m.back = put(m.top, "Backdrop", { box: [0, 0, 1920, 1080], opacity: 0.6 })
  m.video = videoNode()
  m.video.notificationInterval = 0.25
  m.video.observeField("state", "onState")
  m.video.observeField("position", "onPosition")
  m.video.observeField("duration", "onDuration")
  m.video.observeField("availableAudioTracks", "pickSound")
  m.over = put(m.top, "Group", { opacity: 0 })
  art(m.over, "fade-play-bottom", [0, 0, 1920, 1080], "0x000000FF")
  m.series = words(m.over, "", 28, "Medium", "0xFFFFFFE0", 96, 748, 36, { w: 1500 })
  m.title = words(m.over, "", 46, "Bold", "0xFFFFFFFF", 95, 788, 56, { w: 1500 })
  m.bar = put(m.over, "PlayBar", { waiting: true })
  m.buttons = put(m.over, "Buttons", { translation: [96, 954], gap: 18, items: [] })
  m.buttons.observeField("chosen", "onButton")
  m.episodes = put(m.top, "Episodes")
  m.episodes.observeField("chosen", "onEpisode")
  m.episodes.observeField("closed", "wake")
  m.episodes.observeField("trouble", "onNoEpisodes")
  m.panel = put(m.top, "Panel")
  m.panel.observeField("chosen", "onChoice")
  m.panel.observeField("closed", "wake")
  m.subs = put(m.top, "Subtitles")
  m.notice = put(m.top, "Notice", { visible: false, middle: 960 })
  m.notice.observeField("chosen", "again")

  m.play = invalid ' what Nexus said (../API.md)
  m.started = false ' a picture was shown
  m.playing = false ' a video was given to the television, and did not fail
  m.paused = false
  m.jump = invalid ' the moment being chosen
  m.replaying = false ' by the key that goes back by itself
  m.landing = invalid ' the moment asked of the video, not there yet
  m.at = 0.0
  m.total = 0.0
  m.saved = 0.0
  m.failed = [] ' the ways this file did not play here
  m.stumbles = 0
  m.fell = 0
  m.held = invalid
  m.converting = invalid ' the conversion running on the server
  m.awake = false ' the controls are shown
  m.zone = "bar"
end sub

sub enter(first as dynamic)
  if first <> true then return
  params = m.top.params
  m.episode = params.episodeId
  if params.card <> invalid then
    m.back.uri = remote(params.card.back)
    m.title.text = some(params.card.title)
  end if
  m.top.setFocus(true)
  wake()
  begin({ restart: params.restart = true })
end sub

sub leave(_last as dynamic)
  save()
  stopVideo()
  m.global.stale = m.global.stale + 1
end sub

' ── Asking Nexus ────────────────────────────────────────

sub begin(more as object)
  body = { id: m.top.params.id, episodeId: m.episode, failed: m.failed }
  body.append(more)
  m.asked = ask("/api/tv/play", "onPlay", { method: "POST", body: body, timeout: 60 })
end sub

sub onPlay(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  if not answer.ok then
    trouble(answer.error)
    return
  end if
  was = m.play
  m.play = answer.data
  if m.play.same and was <> invalid then
    ' Only the words or the sound changed: the video goes on
    for each key in ["url", "mode", "format", "offset", "conversion", "status"]
      m.play[key] = was[key]
    end for
    pickSound()
  else
    save()
    stopVideo()
    m.converting = m.play.status
    m.at = m.play.position
    m.total = 0.0
    if m.play.duration <> invalid then m.total = m.play.duration
    m.bar.setFields({ at: m.at, total: m.total, waiting: true, note: "" })
    if m.play.status <> invalid then prepare() else start()
  end if
  m.episode = m.play.save.episodeId
  dressUp()
  if was = invalid or some(was.cues) <> some(m.play.cues) then subtitles()
end sub

' What is written, what can be chosen
sub dressUp()
  if some(m.play.art.back) <> "" then m.back.uri = remote(m.play.art.back)
  m.series.text = m.play.over
  m.title.text = m.play.title
  items = []
  if m.play.panel.count() > 0 then items.push({ id: "panel", label: panelName(), icon: "captions", pad: 30 })
  if m.play.save.episodeId <> invalid then items.push({ id: "episodes", label: "Épisodes", icon: "episodes", pad: 30 })
  if m.play.next <> invalid then items.push({ id: "next", label: "Épisode suivant", icon: "next", pad: 30 })
  m.buttons.items = items
  if items.count() = 0 and m.zone = "buttons" then toZone("bar")
  if m.play.previews <> invalid and m.play.previews.ready = true then
    pictures(m.play.previews)
  else
    m.bar.pictures = invalid
    later("previews", 20, "askPictures")
  end if
end sub

function panelName() as string
  names = []
  for each section in m.play.panel
    names.push(section.title)
  end for
  if names.count() = 1 then return names[0]
  if names[names.count() - 1] = "Sous-titres" then return names[names.count() - 2] + " et sous-titres"
  return names.join(" et ")
end function

' ── The video ───────────────────────────────────────────

' A file being converted: its first part has to be there
sub prepare()
  m.waited = ask(m.play.status, "onPrepared")
end sub

sub onPrepared(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.waited) then return
  if answer.ok and answer.data.ready = true then
    m.bar.note = ""
    start()
  else if answer.ok and some(answer.data.failed) = "" then
    note = "Préparation de la vidéo…"
    if answer.data.percent <> invalid then note = "Préparation de la vidéo… " + answer.data.percent.toStr() + " %"
    m.bar.note = note
    later("prepare", 1, "prepare")
  else if answer.ok or answer.status = 404 then
    broken()
  else
    trouble(answer.error)
  end if
end sub

sub start()
  m.started = false
  m.playing = true
  m.video.content = contentOf(m.play.url, m.play.format, m.play.title)
  from = m.play.position - m.play.offset
  ' (a conversion still running looks like a live channel, begun by its end if nothing says otherwise)
  if from <= 0 and m.play.conversion <> invalid then from = 0.1
  if from > 0 then m.video.seek = from
  m.landing = m.play.position
  m.video.control = "play"
end sub

sub stopVideo()
  never("prepare")
  never("previews")
  m.waited = invalid
  m.playing = false
  m.started = false
  m.jump = invalid
  m.bar.jumping = false
  showSubs()
  m.landing = invalid
  m.video.control = "stop"
  m.video.visible = false
  if m.converting <> invalid then tell(m.converting.replace("/status?", "?"), {}, "DELETE")
  m.converting = invalid
end sub

sub onState()
  if not m.playing then return
  state = m.video.state
  if state = "playing" then
    never("stall")
    m.landing = invalid
    if not m.started then
      m.started = true
      m.saved = m.at
      m.video.visible = true
      m.bar.waiting = false
      wake()
    else if m.bar.waiting then
      m.bar.waiting = false
      wake()
    end if
    if m.paused then m.video.control = "pause" ' (a jump made while it was paused)
  else if state = "buffering" then
    if m.started then later("stall", 1, "onStall")
  else if state = "finished" then
    never("stall")
    ' Cut before its end (a conversion that broke, the network): from there again
    if m.total > 0 and m.total - m.at > 90 then broken() else over()
  else if state = "error" then
    never("stall")
    broken()
  end if
end sub

sub onStall()
  m.bar.waiting = true
  wake()
end sub

' It does not play: another way if no picture came, the same again from the moment it stopped
sub broken()
  if m.play = invalid then return
  why = whyNot()
  m.playing = false
  m.video.control = "stop"
  if not m.started then
    m.failed.push(m.play.mode)
    if m.failed.count() > 4 then
      trouble("Cette vidéo ne démarre pas sur cette télévision.")
      return
    end if
  else
    if nowSeconds() - m.fell < 60 then m.stumbles = m.stumbles + 1 else m.stumbles = 1
    m.fell = nowSeconds()
    if m.stumbles > 3 then
      trouble("La vidéo s’arrête sans cesse. Vérifie la connexion de la télévision.")
      return
    end if
  end if
  begin({ position: m.at, version: m.play.version, why: why })
end sub

sub onDuration()
  if m.play <> invalid and m.play.duration = invalid and m.video.duration > 0 then
    m.total = m.play.offset + m.video.duration
    m.bar.total = m.total
  end if
end sub

sub onPosition()
  if m.play = invalid or not m.started then return
  at = m.play.offset + m.video.position
  if m.landing <> invalid then
    if Abs(at - m.landing) > 12 then return ' still where it was before the jump
    m.landing = invalid
  end if
  m.at = at
  m.subs.at = at
  if m.jump = invalid and m.awake then m.bar.at = at
  if Abs(at - m.saved) >= 10 then save()
end sub

' The sound track of the file (a converted stream has only the right one)
sub pickSound()
  if m.play = invalid or m.play.audio = invalid then return
  tracks = m.video.availableAudioTracks
  if tracks = invalid or tracks.count() < 2 then return
  want = m.play.audio
  found = invalid
  if tracks.count() = want.count then
    found = tracks[want.index]
  else
    for each track in tracks
      for each code in want.langs
        if found = invalid and lcase(some(track.language)) = code then found = track
      end for
    end for
  end if
  if found <> invalid and found.track <> m.video.currentAudioTrack then m.video.audioTrack = found.track
end sub

' ── Subtitles, pictures of the bar, progress ────────────

sub subtitles()
  m.subs.cues = []
  m.words = invalid
  if m.play.cues <> invalid then m.words = ask(m.play.cues, "onWords", { timeout: 120 })
end sub

sub onWords(event as object)
  answer = event.getRoSGNode()
  if m.words = invalid or not answer.isSameNode(m.words) then return
  if answer.ok then
    m.subs.at = m.at
    m.subs.cues = answer.data.list
  else
    m.top.go = { say: "Ces sous-titres ne peuvent pas être lus." }
  end if
end sub

sub askPictures()
  if m.play <> invalid then ask(m.play.previewsUrl, "onPictures", { note: { key: m.play.key } })
end sub

sub onPictures(event as object)
  answer = event.getRoSGNode()
  if not answer.ok or m.play = invalid or answer.note.key <> m.play.key then return
  if answer.data.ready = true then pictures(answer.data) else later("previews", 30, "askPictures")
end sub

sub pictures(how as object)
  how.url = remote(how.url)
  m.bar.pictures = how
end sub

sub save()
  if m.play = invalid or not m.started then return
  m.saved = m.at
  tell("/api/tv/progress", { id: m.play.save.id, episodeId: m.play.save.episodeId, position: Int(m.at), duration: Int(m.total) })
end sub

' ── The end, another episode ────────────────────────────

sub over()
  if m.total > 0 then m.at = m.total
  save()
  if m.play.next <> invalid then toEpisode(m.play.next.episodeId) else m.top.go = { back: true }
end sub

sub toEpisode(id as string)
  save()
  m.episode = id
  m.failed = []
  m.stumbles = 0
  m.paused = false
  m.bar.paused = false
  stopVideo()
  m.play = invalid
  m.at = 0.0
  m.subs.cues = []
  m.bar.waiting = true
  m.zone = "bar"
  wake()
  begin({})
end sub

sub onEpisode()
  m.episodes.open = false
  wake()
  if m.episodes.chosen <> some(m.episode) then toEpisode(m.episodes.chosen)
end sub

sub onNoEpisodes()
  m.episodes.open = false
  wake()
  m.top.go = { say: m.episodes.trouble }
end sub

sub onChoice()
  m.panel.open = false
  wake()
  if m.panel.chosen.on = true or m.play = invalid then return
  if m.panel.chosen.id.left(2) = "v:" then m.failed = [] ' another file
  begin({ choose: m.panel.chosen.id, version: m.play.version, key: m.play.key, position: m.at })
end sub

sub trouble(message as string)
  stopVideo()
  m.panel.open = false
  m.episodes.open = false
  hide()
  m.back.opacity = 0.25
  m.notice.visible = true
  m.notice.setFields({ title: "Lecture impossible", button: "Réessayer", message: message })
  m.notice.setFocus(true)
end sub

sub again()
  m.notice.visible = false
  m.back.opacity = 0.6
  m.failed = []
  m.stumbles = 0
  m.play = invalid
  m.bar.waiting = true
  wake()
  if m.at > 0 then begin({ position: m.at }) else begin({ restart: m.top.params.restart = true })
end sub

' ── The controls ────────────────────────────────────────

sub wake()
  if m.panel.open then return
  if not m.awake then
    m.awake = true
    if m.jump = invalid then m.bar.at = m.at
    m.subs.setFields({ bottom: 716, beside: false })
    glide("over", 0.2, [[m.over, "opacity", 1.0]])
  end if
  showSubs()
  toZone(m.zone)
  wait = 4
  if m.jump <> invalid then wait = 10 ' (the time to look at the pictures)
  later("hide", wait, "hideLater")
end sub

sub showSubs()
  if m.started and m.jump = invalid and not m.episodes.open then m.subs.opacity = 1 else m.subs.opacity = 0
end sub

sub hideLater()
  if m.started and not m.paused and not m.bar.waiting and not m.panel.open and not m.episodes.open then hide()
end sub

sub hide()
  never("hide")
  forget()
  m.awake = false
  m.zone = "bar"
  m.bar.lit = true
  m.subs.bottom = 976
  glide("over", 0.3, [[m.over, "opacity", 0.0]])
  m.top.setFocus(true)
end sub

sub toZone(zone as string)
  if zone = "buttons" then forget()
  m.zone = zone
  m.bar.lit = zone = "bar"
  if m.panel.open or m.episodes.open then return
  if zone = "bar" then m.top.setFocus(true) else m.buttons.setFocus(true)
end sub

sub onButton()
  id = m.buttons.chosen
  if id = "panel" then
    openPanel()
  else if id = "episodes" then
    m.episodes.setFields({ title: m.top.params.id, current: some(m.episode) })
    m.episodes.open = true
    showSubs()
    glide("over", 0.2, [[m.over, "opacity", 0.0]])
    m.awake = false
  else if id = "next" then
    toEpisode(m.play.next.episodeId)
  end if
end sub

sub openPanel()
  if m.play = invalid or m.play.panel.count() = 0 then return
  forget()
  m.panel.setFields({ sections: m.play.panel, hint: some(m.play.hint) })
  m.panel.open = true
  m.awake = false
  m.subs.setFields({ bottom: 976, beside: true })
  glide("over", 0.2, [[m.over, "opacity", 0.0]])
end sub

' « OK »: to the moment chosen, and on from there; else a pause, or its end
sub ok()
  if m.jump = invalid then
    toggle()
  else
    land()
    if m.paused then toggle()
  end if
end sub

sub toggle()
  if not m.started then return
  m.paused = not m.paused
  m.bar.paused = m.paused
  if m.paused then
    m.video.control = "pause"
    save()
  else
    m.video.control = "resume"
  end if
  wake()
end sub

' ── Jumps ───────────────────────────────────────────────

' A moment is chosen, and nothing more: « OK » goes there. Left (Back, another button, ten seconds without a key), it is forgotten
sub hop(seconds as float)
  never("land")
  m.replaying = false
  if not m.started or m.total <= 0 then return
  if m.jump = invalid then m.jump = m.at
  m.jump = clamp(m.jump + seconds, 0, m.total - 2)
  m.bar.setFields({ at: m.jump, jumping: true })
  m.zone = "bar"
  showSubs() ' (the picture of the moment stands there)
  wake()
end sub

' « Instant replay »: on a Roku, this key goes back by itself (three times in a row: 30 s, once)
sub replay()
  alone = m.jump = invalid or m.replaying
  hop(-10)
  m.replaying = alone
  if alone then later("land", 0.8, "land")
end sub

sub forget()
  never("land")
  if m.jump = invalid then return
  m.jump = invalid
  m.bar.setFields({ jumping: false, at: m.at })
  showSubs()
end sub

sub land()
  if m.jump = invalid then return
  target = m.jump
  m.at = target
  forget()
  wake()
  spot = target - m.play.offset
  if m.play.conversion <> invalid and (spot < 0 or (m.video.duration > 0 and spot > m.video.duration)) then
    ' Outside of what is converted so far: converted again from there
    begin({ position: target, version: m.play.version })
  else
    m.landing = target
    m.video.seek = spot
    later("landed", 6, "onLanded")
  end if
end sub

sub onLanded()
  m.landing = invalid
end sub

' A held key goes faster and faster
sub hold(key as string, seconds as float)
  m.held = { key: key, step: seconds, n: 0 }
  hop(seconds)
  later("hold", 0.45, "onHold")
end sub

sub onHold()
  if m.held = invalid then return
  m.held.n = m.held.n + 1
  faster = 1
  if m.held.n > 10 then faster = 2
  if m.held.n > 24 then faster = 4
  if m.held.n > 45 then faster = 8
  hop(m.held.step * faster)
  later("hold", 0.12, "onHold")
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then
    if m.held <> invalid and m.held.key = key then m.held = invalid
    return false
  end if
  if m.notice.visible then return false
  if m.zone = "buttons" and (key = "left" or key = "right") then
    wake() ' (the last button of its side)
  else if key = "back" then
    if m.jump <> invalid then
      forget()
      wake()
    else if m.awake and m.started then
      hide()
    else
      return false ' leaves the video
    end if
  else if key = "OK" or key = "play" then
    ok()
  else if key = "left" then
    hold(key, -10)
  else if key = "right" then
    hold(key, 10)
  else if key = "rewind" then
    hold(key, -30)
  else if key = "fastforward" then
    hold(key, 30)
  else if key = "replay" then
    replay()
  else if key = "options" then
    openPanel()
  else if key = "down" then
    if m.awake and m.buttons.items.count() > 0 then m.zone = "buttons"
    wake()
  else if key = "up" then
    if m.awake and m.zone = "bar" and m.started and not m.paused then
      hide()
    else
      m.zone = "bar"
      wake()
    end if
  end if
  return true
end function
