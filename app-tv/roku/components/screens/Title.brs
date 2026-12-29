sub init()
  t = ink()
  m.top.menu = "title"
  m.top.clock = t.label
  if t.dark then m.top.clock = "0xFFFFFFFF"
  m.page = put(m.top, "Group")
  m.back = put(m.page, "Backdrop", { box: [420, -116, 1640, 923] })
  art(m.page, "fade-title-left", [0, 0, 1920, 1080], t.bg)
  art(m.page, "fade-title-bottom", [0, 0, 1920, 1080], t.bg)
  m.head = put(m.page, "Group")
  m.logo = put(m.head, "Poster", { translation: [177, 84], width: 808, height: 206 })
  m.title = words(m.head, "", 76, "Bold", t.label, 181, 84, 84)
  m.long = words(m.head, "", 56, "Bold", t.label, 182, 84, 64, { w: 860, lines: 3 })
  m.facts = put(m.head, "Facts", { colour: t.label })
  m.over = words(m.head, "", 28, "Regular", t.label, 184, 0, 39, { w: 820, lines: 3 })
  m.buttons = put(m.head, "Buttons", { translation: [187, 502], over: t.dark })
  m.buttons.observeField("chosen", "onButton")
  m.tabs = put(m.head, "Tabs", { translation: [184, 616], visible: false })
  m.tabs.observeField("chosen", "onTab")
  m.shelves = put(m.page, "Shelves", { translation: [0, 699] })
  m.shelves.observeField("chosen", "onChosen")
  m.shelves.observeField("row", "slide")
  m.edge = art(m.top, "fade-rail", [0, 0, 164, 1080], t.bg)
  m.edge.opacity = 0
  m.waiting = put(m.top, "Waiting", { rows: [[716, "episode"]] })
  m.notice = put(m.top, "Notice", { visible: false })
  m.notice.observeField("chosen", "load")
  m.panel = put(m.top, "Panel")
  m.panel.observeField("chosen", "onVersion")
  m.panel.observeField("closed", "place")
  m.zone = "buttons"
  m.seen = -1
end sub

sub enter(first as dynamic)
  if first = true and m.top.params.card <> invalid then showHead(m.top.params.card)
  if first = true or m.seen <> m.global.stale then load()
  place()
end sub

sub place()
  if m.notice.visible then
    m.notice.setFocus(true)
  else if m.panel.open then
    m.panel.setFocus(true)
  else if m.zone = "tabs" then
    m.tabs.setFocus(true)
  else if m.zone = "shelves" then
    m.shelves.setFocus(true)
  else
    m.buttons.setFocus(true)
  end if
end sub

sub load()
  m.seen = m.global.stale
  m.waiting.on = m.data = invalid
  m.asked = ask("/api/tv/title/" + m.top.params.id, "onTitle", { make: "title" })
end sub

sub onTitle(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  m.waiting.on = false
  if not answer.ok then
    if m.data <> invalid then return
    m.page.visible = false
    m.notice.visible = true
    m.notice.setFields({ title: "Impossible d’ouvrir ce titre", button: "Réessayer", message: answer.error })
    if m.top.isInFocusChain() then place()
    return
  end if
  had = m.notice.visible
  m.notice.visible = false
  m.page.visible = true
  m.data = answer.data
  showHead(m.data.card)
  tabs = m.data.tabs
  m.tabs.visible = tabs.count() > 1
  if m.tabs.visible then
    m.tabs.items = tabs
    m.tabs.current = m.data.tab
  end if
  ' Episodes stand under the pills; without episodes the first shelf shows its top
  m.rest = 699
  if tabs.count() = 0 then m.rest = 640
  first = m.shelves.rows = invalid
  m.shelves.rows = answer.rows
  if first and m.data.focus <> invalid then toEpisode(m.data.focus)
  slide()
  if had then place()
end sub

sub toEpisode(id as string)
  row = m.shelves.rows.getChild(0)
  for i = 0 to row.getChildCount() - 1
    if row.getChild(i).card.id = id then m.shelves.at = [0, i]
  end for
end sub

' ── The top ─────────────────────────────────────────────

sub showHead(card as object)
  t = ink()
  m.back.uri = some(card.back)
  ' (a logo is often white: not on the light appearance)
  hasLogo = t.dark and some(card.logo) <> ""
  m.logo.visible = hasLogo
  m.logo.uri = ""
  if hasLogo then m.logo.uri = card.logo
  m.title.text = card.title
  m.title.visible = true
  long = not hasLogo and widthOf(m.title) > 800
  m.title.visible = not hasLogo and not long
  m.long.visible = long
  if long then m.long.text = card.title
  m.over.text = some(card.overview)
  ' From the bottom: the words stand on the buttons
  y = 502 - 10
  if m.over.text <> "" then
    y = y - 18 - m.over.localBoundingRect().height
    m.over.translation = [184, y + 2.6]
  end if
  y = y - 54
  m.facts.setFields({ text: some(card.facts), rating: some(card.rating), translation: [184, y] })
  if hasLogo then
    m.logo.translation = [177, y - 224]
  else if long then
    m.long.translation = [182, y - 20 - m.long.localBoundingRect().height]
  else
    m.title.translation = [181, y - 104]
  end if
  drawButtons()
end sub

sub drawButtons()
  items = [{ id: "play", label: "Lecture", icon: "play" }]
  if m.data <> invalid then
    if m.data.play <> invalid then items[0].label = m.data.play.label else items = []
    if m.data.restart = true then items.push({ id: "restart", label: "Depuis le début", icon: "restart", pad: 32 })
    heart = "plus"
    if m.data.favorite = true then heart = "check"
    items.push({ id: "mine", icon: heart, round: true })
    if m.data.versions <> invalid then items.push({ id: "versions", label: m.data.versions.label, icon: "languages", pad: 32 })
    if some(m.data.card.full).len() > some(m.data.card.overview).len() then items.push({ id: "about", icon: "info", round: true })
  end if
  m.buttons.items = items
end sub

sub onButton()
  id = m.buttons.chosen
  if id = "play" or id = "restart" then
    params = { id: m.top.params.id, restart: id = "restart", card: m.top.params.card }
    if m.data <> invalid and m.data.play <> invalid then params.episodeId = m.data.play.episodeId
    m.top.go = { open: "Player", params: params }
  else if id = "mine" then
    m.data.favorite = not (m.data.favorite = true)
    keep({ id: m.top.params.id, act: "title", favorite: m.data.favorite })
    drawButtons()
  else if id = "versions" then
    m.panel.setFields({ sections: [{ title: m.data.versions.title, items: m.data.versions.options }], hint: some(m.data.versions.hint) })
    m.panel.open = true
  else if id = "about" then
    m.panel.setFields({ sections: [{ title: m.data.card.title, text: m.data.card.full }], hint: "" })
    m.panel.open = true
  end if
end sub

sub onVersion()
  m.panel.open = false
  place()
  if m.panel.chosen.on = true then return
  ask("/api/tv/title/" + m.top.params.id + "/choose", "onKept", { method: "POST", body: { choose: m.panel.chosen.id } })
end sub

sub onKept(event as object)
  if event.getRoSGNode().ok then load() else m.top.go = { say: event.getRoSGNode().error }
end sub

' ── Seasons, episodes ───────────────────────────────────

sub onTab()
  m.tabs.current = m.tabs.chosen
  m.season = ask("/api/tv/title/" + m.top.params.id + "/episodes?tab=" + urlPart(m.tabs.chosen), "onSeason", { make: "episodes" })
end sub

sub onSeason(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.season) or m.shelves.rows = invalid then return
  if not answer.ok then
    m.top.go = { say: answer.error }
    return
  end if
  ' The other shelves stay; the list draws its new first one
  rows = m.shelves.rows
  while rows.getChildCount() > 1
    answer.rows.appendChild(rows.getChild(1))
  end while
  m.shelves.rows = answer.rows
  m.shelves.at = [0, 0]
end sub

sub onChosen()
  found = m.shelves.chosen
  if found.look = "episode" then
    m.top.go = { open: "Player", params: { id: m.top.params.id, episodeId: found.card.id, card: m.data.card } }
  else
    openCard(found)
  end if
end sub

' ── From one part to another ────────────────────────────

sub slide()
  if m.rest = invalid then return
  up = 0
  if m.zone = "shelves" and (m.shelves.row > 0 or m.data.tabs.count() = 0) then up = m.rest - 118
  if up = m.up then return
  seconds = 0.32
  if m.up = invalid then seconds = 0.01
  m.up = up
  edge = 0.0
  if up > 0 then edge = 1.0
  glide("slide", seconds, [[m.page, "translation", [0, -up]], [m.shelves, "translation", [0, m.rest]], [m.edge, "opacity", edge], [m.head, "opacity", 1 - edge]])
end sub

sub toZone(zone as string)
  m.zone = zone
  slide()
  place()
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or m.notice.visible then return false
  if key = "down" then
    if m.zone = "buttons" and m.tabs.visible then
      toZone("tabs")
    else if m.zone <> "shelves" and m.shelves.rows <> invalid and m.shelves.rows.getChildCount() > 0 then
      toZone("shelves")
    end if
    return true
  else if key = "up" then
    if m.zone = "shelves" and m.tabs.visible then
      toZone("tabs")
    else if m.zone <> "buttons" then
      toZone("buttons")
    end if
    return true
  else if key = "play" then
    m.buttons.chosen = "play"
    return true
  end if
  return false
end function
