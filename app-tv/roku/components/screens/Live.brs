sub init()
  put(m.top, "Rectangle", { width: 1920, height: 1080, color: "0x000000FF" })
  m.video = videoNode()
  m.video.observeField("state", "onState")
  ' Before the picture: the channel's logo and what is going on
  m.wait = put(m.top, "Group")
  m.logo = put(m.wait, "Poster", { translation: [768, 262], width: 384, height: 186, loadDisplayMode: "scaleToFit" })
  m.word = words(m.wait, "", 29, "Regular", "0xFFFFFFC2", 460, 486, 42, { w: 1000, align: "center", lines: 3 })
  m.over = put(m.top, "Group", { opacity: 0 })
  art(m.over, "fade-live-bottom", [0, 0, 1920, 1080], "0x000000FF")
  m.head = put(m.over, "Group")
  m.pill = put(m.head, "Group", { translation: [96, 638] })
  m.sub = words(m.head, "", 26, "Medium", "0xFFFFFFE0", 294, 642, 34, { w: 900 })
  m.name = words(m.head, "", 64, "Bold", "0xFFFFFFFF", 95, 694, 74, { w: 1230 })
  m.programme = words(m.over, "", 26, "Medium", "0xFFFFFFE0", 96, 734, 34, { w: 1230 })
  m.buttons = put(m.over, "Buttons", { gap: 18 })
  m.buttons.observeField("chosen", "onButton")
  m.label = words(m.over, "", 26, "SemiBold", "0xFFFFFFE0", 96, 796, 32, { w: 1400 })
  m.row = put(m.over, "Shelves", { translation: [0, 844], left: 96 })
  m.row.observeField("chosen", "onChannel")

  m.play = invalid ' what Nexus said (../API.md)
  m.started = false ' a picture was shown
  m.paused = false
  m.down = false
  m.awake = false
  m.zone = "row"
  m.stumbles = 0
  m.fell = 0
end sub

sub enter(first as dynamic)
  if first <> true then return
  tune(m.top.params.card, 0)
end sub

sub leave(_last as dynamic)
  m.asked = invalid
  m.video.control = "stop"
  m.global.stale = m.global.stale + 1 ' (« Récemment regardées »)
end sub

' ── A channel ───────────────────────────────────────────

' Its name shows at once; `wait`: seconds before Nexus is asked (several channels passed one after the other)
sub tune(card as object, wait as float)
  halt()
  m.card = card
  m.stumbles = 0
  m.name.text = some(card.title)
  m.sub.text = some(card.sub)
  m.favorite = card.favorite = true
  m.logo.uri = remote(card.logo)
  programme(invalid, invalid)
  toRow()
  wake()
  if wait > 0 then later("load", wait, "load") else load()
end sub

sub halt()
  for each timer in ["load", "silence", "stall", "programme"]
    never(timer)
  end for
  m.asked = invalid
  m.play = invalid
  m.started = false
  m.paused = false
  m.down = false
  m.video.control = "stop"
  m.video.visible = false
  m.wait.visible = true
  m.word.text = "Connexion à la chaîne…"
  status()
end sub

sub load()
  look([])
end sub

' tried: the streams that did not play
sub look(tried as object, why = "" as string)
  body = { id: m.card.id, tried: tried, from: m.top.params.from, why: why }
  m.asked = ask("/api/tv/live", "onLive", { make: "live", method: "POST", body: body, timeout: 100 })
end sub

sub onLive(event as object)
  answer = event.getRoSGNode()
  if m.asked = invalid or not answer.isSameNode(m.asked) then return
  m.asked = invalid
  if not answer.ok then
    dead(answer.error)
    return
  end if
  m.play = answer.data
  m.name.text = m.play.title
  m.sub.text = some(m.play.sub)
  m.favorite = m.play.favorite
  m.logo.uri = remote(m.play.logo)
  programme(m.play.now, m.play.next)
  if m.row.rows = invalid and answer.rows <> invalid and answer.rows.getChildCount() > 0 then
    m.label.text = some(m.play.row)
    m.row.rows = answer.rows
    toRow()
    if m.awake and m.zone = "row" then m.row.setFocus(true)
  end if
  dressButtons()
  content = contentOf(m.play.url, m.play.format, m.play.title)
  content.live = true
  m.video.content = content
  m.video.control = "play"
  later("silence", 25, "onSilence")
end sub

sub onState()
  state = m.video.state
  if m.play = invalid then return
  if state = "playing" then
    never("silence")
    never("stall")
    m.started = true
    m.video.visible = true
    m.wait.visible = false
    status()
    wake()
  else if state = "buffering" and m.started then
    later("stall", 2, "onStall")
    later("silence", 25, "onSilence")
  else if state = "error" or state = "finished" then
    broken()
  end if
end sub

sub onStall()
  status(true)
  wake()
end sub

sub onSilence()
  broken()
end sub

' The next stream when this one never showed anything; all of them again when it stopped
sub broken()
  never("silence")
  never("stall")
  why = whyNot()
  m.video.control = "stop"
  tried = m.play.tried
  m.play = invalid ' (what the video still says is about the one before)
  if m.started then
    if nowSeconds() - m.fell < 60 then m.stumbles = m.stumbles + 1 else m.stumbles = 1
    m.fell = nowSeconds()
    if m.stumbles > 3 then
      dead("La chaîne s’arrête sans cesse.")
      return
    end if
    tried = []
  end if
  status(true)
  look(tried, why)
end sub

sub dead(message as string)
  halt()
  m.down = true
  m.word.text = message
  status()
  dressButtons()
  wake()
end sub

' ── What is written ─────────────────────────────────────

sub status(again = false as boolean)
  text = "CONNEXION…"
  if m.down then text = "HORS LIGNE"
  if m.started and not again then text = "EN DIRECT"
  if m.paused then text = "EN PAUSE"
  if m.said = text then return
  m.said = text
  m.pill.removeChildrenIndex(m.pill.getChildCount(), 0)
  colour = "0xFFFFFF2E"
  if text = "EN DIRECT" then colour = "0xD70015FF"
  back = shape(m.pill, 21, [0, 0, 100, 42], colour)
  x = 18
  if text = "EN DIRECT" then
    art(m.pill, "dot", [18, 15.5, 11, 11])
    x = 39
  end if
  label = words(m.pill, text, 23, "Bold", "0xFFFFFFFF", x, 0, 42)
  back.width = x + widthOf(label) + 18
  m.sub.translation = [96 + back.width + 18, m.sub.translation[1]]
end sub

' What is on, then what comes after it
sub programme(now as dynamic, after as dynamic)
  never("programme")
  m.after = after
  y = 0
  m.programme.text = ""
  if now <> invalid then
    m.programme.text = hourAt(Int(now.start / 1000)) + " – " + hourAt(Int(now.end / 1000)) + " · " + now.title
    y = -40
    later("programme", clamp(now.end / 1000 - nowSeconds(), 5, 86400), "onNextProgramme")
  end if
  m.head.translation = [0, y]
end sub

sub onNextProgramme()
  programme(m.after, invalid)
end sub

sub dressButtons()
  heart = "heart"
  if m.favorite then heart = "heart-on"
  items = []
  if m.down then items.push({ id: "retry", label: "Réessayer", icon: "retry", pad: 30 })
  items.push({ id: "heart", icon: heart, round: true })
  items.push({ id: "all", label: "Toutes les chaînes", icon: "channels", pad: 30 })
  m.buttons.items = items
  m.buttons.translation = [1824 - m.buttons.wide, 688]
end sub

' ── The controls ────────────────────────────────────────

' The channel that plays stands under the focus
function placeInRow() as integer
  if m.row.rows = invalid then return -1
  row = m.row.rows.getChild(0)
  for i = 0 to row.getChildCount() - 1
    if row.getChild(i).card.id = m.card.id then return i
  end for
  return -1
end function

sub toRow()
  place = placeInRow()
  if place >= 0 then m.row.at = [0, place]
end sub

sub wake()
  if m.buttons.items = invalid then dressButtons()
  if not m.awake then
    m.awake = true
    m.zone = "row"
    toRow()
    glide("over", 0.2, [[m.over, "opacity", 1.0]])
  end if
  if m.zone = "row" and m.row.rows <> invalid then
    m.row.setFocus(true)
  else if m.zone = "row" and not m.down then
    m.top.setFocus(true)
  else
    m.zone = "buttons"
    m.buttons.setFocus(true)
  end if
  later("hide", 5, "hideLater")
end sub

sub hideLater()
  if m.started and not m.paused then hide()
end sub

sub hide()
  never("hide")
  m.awake = false
  glide("over", 0.3, [[m.over, "opacity", 0.0]])
  m.top.setFocus(true)
end sub

sub onChannel()
  card = m.row.chosen.card
  if card.id <> m.card.id or m.down then
    tune(card, 0)
  else if m.started then
    hide()
  end if
end sub

sub onButton()
  id = m.buttons.chosen
  if id = "all" then
    m.top.go = { page: "iptv" }
  else if id = "retry" then
    tune(m.card, 0)
  else if id = "heart" then
    m.favorite = not m.favorite
    dressButtons()
    keep({ id: m.card.id, act: "channel", favorite: m.favorite })
    if m.favorite then m.top.go = { say: "Ajoutée aux favoris" } else m.top.go = { say: "Retirée des favoris" }
  end if
  if id = "heart" then wake()
end sub

' Up and down without the controls: the channel before, the one after
sub zap(by as integer)
  place = placeInRow()
  if place < 0 then return
  row = m.row.rows.getChild(0)
  n = row.getChildCount()
  tune(row.getChild((place + by + n) mod n).card, 0.5)
end sub

' A pause of a live: from the same picture if it was short, from now on otherwise
sub toggle()
  if not m.started then return
  m.paused = not m.paused
  if m.paused then
    m.since = nowSeconds()
    m.video.control = "pause"
  else if nowSeconds() - m.since < 20 then
    m.video.control = "resume"
  else
    tune(m.card, 0)
    return
  end if
  status()
  wake()
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  if key = "back" then
    if not m.awake or not m.started then return false ' leaves the channel
    hide()
  else if key = "play" then
    toggle()
  else if not m.awake and key = "up" then
    zap(-1)
  else if not m.awake and key = "down" then
    zap(1)
  else
    if m.awake and key = "up" then m.zone = "buttons"
    if m.awake and key = "down" then m.zone = "row"
    wake()
  end if
  return true
end function
