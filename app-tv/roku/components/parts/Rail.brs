sub init()
  m.shut = put(m.top, "Group")
  m.wide = put(m.top, "Group", { visible: false, opacity: 0 })
  m.index = 0
end sub

sub draw()
  items = m.top.items
  if items = invalid or items.count() = 0 then return
  t = ink()
  m.shut.removeChildrenIndex(m.shut.getChildCount(), 0)
  n = items.count()
  h = n * 70 + 18
  top = 540 - h / 2
  art(m.shut, "rail-" + t.name + ".9", [44, top, 88, h])
  for i = 0 to n - 1
    y = top + 12 + i * 70
    colour = t.icon
    if items[i].id = m.top.current then
      shape(m.shut, 32, [56, y, 64, 64], t.on)
      colour = t.label
      m.index = i
    end if
    art(m.shut, "menu-" + items[i].id, [72.5, y + 16.5, 31, 31], colour)
  end for
  m.rows = invalid ' the open menu is drawn when it opens
end sub

sub drawOpen()
  t = ink()
  items = m.top.items
  m.wide.removeChildrenIndex(m.wide.getChildCount(), 0)
  m.scrim = art(m.wide, "fade-menu", [0, 0, 1920, 1080], "0x000000FF")
  m.panel = put(m.wide, "Group", { translation: [44, 54] })
  lift = art(m.panel, "lift-panel", [-110, -80, 612, 1192])
  lift.opacity = t.lift
  art(m.panel, "panel-" + t.name + ".9", [0, 0, 392, 972])
  art(m.panel, "logo-56", [36, 32, 56, 56])
  words(m.panel, "Nexus", 36, "Bold", t.label, 110, 32, 56)
  m.rows = []
  for i = 0 to items.count() - 1
    row = { box: put(m.panel, "Group", { translation: [20, 118 + i * 80], scaleRotateCenter: [176, 36] }) }
    row.shadow = art(row.box, "lift-button", [-44, -30, 440, 160])
    row.shadow.opacity = 0
    if items[i].id = m.top.current then shape(row.box, 36, [0, 0, 352, 72], t.on)
    row.back = shape(row.box, 36, [0, 0, 352, 72], t.focusBg)
    row.back.opacity = 0
    row.icon = art(row.box, "menu-" + items[i].id, [24, 20.5, 31, 31], t.label)
    row.text = words(row.box, items[i].label, 29, "SemiBold", t.label, 77, 0, 72)
    if items[i].id <> m.top.current then row.text.font = face("Medium", 29)
    m.rows.push(row)
  end for
  put(m.panel, "Rectangle", { translation: [20, 873], width: 352, height: 1, color: t.sep })
  user = m.top.user
  if user <> invalid and user.initial <> invalid then
    shape(m.panel, 26, [38, 892, 52, 52], "0x5856D6FF")
    words(m.panel, user.initial, 25, "SemiBold", "0xFFFFFFFF", 38, 892, 52, { w: 52, align: "center" })
    words(m.panel, user.name, 27, "Medium", t.label, 108, 892, 52, { w: 250 })
  end if
end sub

sub onOpen()
  if m.top.open then
    if m.rows = invalid then drawOpen()
    for i = 0 to m.top.items.count() - 1
      if m.top.items[i].id = m.top.current then m.index = i
    end for
    m.lit = invalid
    m.wide.visible = true
    m.panel.translation = [14, 54]
    light(m.index)
    glide("open", 0.22, [[m.wide, "opacity", 1.0], [m.shut, "opacity", 0.0], [m.panel, "translation", [44, 54]]])
  else
    glide("open", 0.18, [[m.wide, "opacity", 0.0], [m.shut, "opacity", 1.0]], "onShut")
  end if
end sub

sub onShut(event as object)
  if event.getData() = "stopped" and not m.top.open then
    m.wide.visible = false
    if m.lit <> invalid and m.rows <> invalid then unlight()
    m.lit = invalid
  end if
end sub

sub light(index as integer)
  t = ink()
  moves = []
  if m.lit <> invalid then
    was = m.rows[m.lit]
    was.text.color = t.label
    was.icon.blendColor = t.label
    moves.append([[was.box, "scale", [1.0, 1.0]], [was.back, "opacity", 0.0], [was.shadow, "opacity", 0.0]])
  end if
  m.index = index
  m.lit = index
  row = m.rows[index]
  row.text.color = t.focusFg
  row.icon.blendColor = t.focusFg
  moves.append([[row.box, "scale", [1.04, 1.04]], [row.back, "opacity", 1.0], [row.shadow, "opacity", 1.0]])
  glide("light", 0.14, moves)
end sub

sub unlight()
  t = ink()
  row = m.rows[m.lit]
  row.text.color = t.label
  row.icon.blendColor = t.label
  row.box.scale = [1.0, 1.0]
  row.back.opacity = 0
  row.shadow.opacity = 0
  m.lit = invalid
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or not m.top.open then return false
  if key = "up" then
    if m.index > 0 then light(m.index - 1)
    return true
  else if key = "down" then
    if m.index < m.top.items.count() - 1 then light(m.index + 1)
    return true
  else if key = "OK" then
    m.top.chosen = m.top.items[m.index].id
    return true
  else if key = "left" then
    return true
  end if
  return false
end function
