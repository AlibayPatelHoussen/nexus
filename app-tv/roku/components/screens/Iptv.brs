sub init()
  t = ink()
  m.top.menu = "iptv"
  m.top.clock = t.label
  title = words(m.top, "IPTV", 60, "Bold", t.label, 182, 34, 72)
  m.filters = put(m.top, "Buttons", { translation: [184 + widthOf(title) + 60, 35], over: false, gap: 16, items: [] })
  m.filters.observeField("chosen", "onFilter")
  m.shelves = put(m.top, "Shelves", { translation: [0, 144] })
  m.shelves.observeField("chosen", "onChosen")
  art(m.top, "fade-rail", [0, 150, 164, 930], t.bg)
  m.waiting = put(m.top, "Waiting", { rows: [[212, "channel"], [566, "channel"], [914, "channel"]], on: true })
  m.notice = put(m.top, "Notice", { visible: false })
  m.notice.observeField("chosen", "load")
  m.panel = put(m.top, "Panel")
  m.panel.observeField("chosen", "onOption")
  m.panel.observeField("closed", "place")
  m.up = false
  m.seen = -1
end sub

sub enter(first as dynamic)
  if first = true or m.seen <> m.global.stale then load()
  place()
end sub

sub place()
  if m.notice.visible then
    m.notice.setFocus(true)
  else if m.panel.open then
    m.panel.setFocus(true)
  else if m.up then
    m.filters.setFocus(true)
  else
    m.shelves.setFocus(true)
  end if
end sub

sub load()
  m.seen = m.global.stale
  m.asked = ask("/api/tv/page/iptv", "onPage", { make: "page" })
end sub

sub onPage(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  m.waiting.on = false
  empty = invalid
  if not answer.ok then
    if m.shelves.rows <> invalid then return
    empty = { title: "Impossible d’ouvrir l’IPTV", message: answer.error, button: "Réessayer" }
  else if answer.data.empty <> invalid then
    empty = answer.data.empty
    empty.button = ""
  end if
  had = m.notice.visible
  m.notice.visible = empty <> invalid
  m.shelves.visible = empty = invalid
  if empty <> invalid then
    m.notice.setFields({ title: empty.title, button: empty.button, message: empty.message })
  else
    m.data = answer.data
    items = []
    for each filter in m.data.filters
      icon = "categories"
      if filter.id = "country" then icon = "pays"
      items.push({ id: filter.id, label: filter.label, icon: icon, pad: 30 })
    end for
    if m.filters.items.count() <> items.count() then m.filters.items = items
    m.shelves.rows = answer.rows
  end if
  if m.top.isInFocusChain() or had then place()
end sub

sub onFilter()
  for each filter in m.data.filters
    if filter.id = m.filters.chosen then
      m.panel.setFields({ sections: [{ title: filter.label, items: filter.options }], hint: "" })
      m.panel.open = true
    end if
  end for
end sub

sub onOption()
  m.top.go = { open: "Grid", params: { more: m.panel.chosen.more } }
end sub

sub onChosen()
  openCard(m.shelves.chosen)
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or m.notice.visible then return false
  if key = "up" and not m.up and m.filters.items.count() > 0 then
    m.up = true
    place()
    return true
  else if key = "down" and m.up and m.shelves.rows <> invalid then
    m.up = false
    place()
    return true
  end if
  return false
end function
