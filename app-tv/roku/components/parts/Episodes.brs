sub init()
  m.top.visible = false
  put(m.top, "Rectangle", { width: 1920, height: 1080, color: "0x00000080" })
  art(m.top, "fade-play-bottom", [0, 0, 1920, 1080], "0x000000FF")
  m.sheet = put(m.top, "Group")
  m.name = words(m.sheet, "Épisodes", 32, "Bold", "0xFFFFFFFF", 96, 570, 40)
  m.tabs = put(m.sheet, "Tabs", { translation: [96, 562], visible: false, wide: 1728 })
  m.tabs.observeField("chosen", "onTab")
  m.shelves = put(m.sheet, "Shelves", { translation: [0, 645], left: 96 })
  m.shelves.observeField("chosen", "onChosen")
  m.waiting = put(m.sheet, "Waiting", { rows: [[662, "episode"]], left: 96 })
  m.up = false
end sub

sub onOpen()
  if m.top.open then
    m.top.visible = true
    m.top.opacity = 0
    m.sheet.translation = [0, 40]
    glide("open", 0.22, [[m.top, "opacity", 1.0], [m.sheet, "translation", [0, 0]]])
    m.up = false
    m.waiting.on = m.shelves.rows = invalid
    season("around=" + m.top.current)
    place()
  else if m.top.visible then
    m.waiting.on = false
    glide("open", 0.18, [[m.top, "opacity", 0.0]], "onShut")
  end if
end sub

sub onShut(event as object)
  if event.getData() = "stopped" and not m.top.open then m.top.visible = false
end sub

sub place()
  if m.up then
    m.tabs.setFocus(true)
  else if m.shelves.rows <> invalid then
    m.shelves.setFocus(true)
  else
    m.top.setFocus(true)
  end if
end sub

sub season(which as string)
  m.asked = ask("/api/tv/title/" + m.top.title + "/episodes?" + which, "onSeason", { make: "episodes" })
end sub

sub onSeason(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  m.waiting.on = false
  if not answer.ok then
    m.top.trouble = answer.error
    return
  end if
  if answer.data.tabs.count() > 1 and not m.tabs.visible then
    m.name.visible = false
    m.tabs.visible = true
    m.tabs.items = answer.data.tabs
  end if
  m.tabs.current = answer.data.tab
  first = m.shelves.rows = invalid
  m.shelves.rows = answer.rows
  m.shelves.at = [0, 0]
  toCurrent()
  if first and m.top.open then place()
end sub

sub toCurrent()
  row = m.shelves.rows.getChild(0)
  for i = 0 to row.getChildCount() - 1
    if row.getChild(i).card.id = m.top.current then m.shelves.at = [0, i]
  end for
end sub

sub onTab()
  m.tabs.current = m.tabs.chosen
  season("tab=" + urlPart(m.tabs.chosen))
end sub

sub onChosen()
  m.top.chosen = m.shelves.chosen.card.id
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or not m.top.open then return false
  if key = "up" and not m.up and m.tabs.visible then
    m.up = true
    place()
  else if key = "down" and m.up then
    m.up = false
    place()
  else if key = "back" or key = "options" then
    m.top.open = false
    m.top.closed = true
  end if
  return true
end function
