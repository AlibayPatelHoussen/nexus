sub init()
  m.top.visible = false
  m.shade = art(m.top, "fade-panel-right", [0, 0, 1920, 1080], "0x000000FF")
  m.panel = put(m.top, "Group")
end sub

sub onOpen()
  if m.top.open then
    draw()
    m.top.visible = true
    m.top.opacity = 0
    m.panel.translation = [1276, m.y]
    glide("open", 0.2, [[m.top, "opacity", 1.0], [m.panel, "translation", [1246, m.y]]])
    m.top.setFocus(true)
  else if m.top.visible then
    glide("open", 0.16, [[m.top, "opacity", 0.0]], "onShut")
  end if
end sub

sub onShut(event as object)
  if event.getData() = "stopped" and not m.top.open then m.top.visible = false
end sub

' ── What it holds: lines with their place, drawn when they come in sight ──

sub draw()
  t = ink()
  m.panel.removeChildrenIndex(m.panel.getChildCount(), 0)
  m.lines = []
  m.stops = [] ' lines that take the focus
  first = invalid
  y = 0
  for i = 0 to m.top.sections.count() - 1
    section = m.top.sections[i]
    if i > 0 then
      m.lines.push({ kind: "rule", y: y + 26, h: 1 })
      y = y + 53
    end if
    m.lines.push({ kind: "title", y: y, h: 40, text: section.title })
    y = y + 54
    if section.text <> invalid then
      m.text = words(m.panel, section.text, 27, "Regular", t.label, 48, 0, 39, { w: 524, lines: 60 })
      m.lines.push({ kind: "text", y: y, h: m.text.localBoundingRect().height, text: section.text })
      y = y + m.text.localBoundingRect().height + 12
    else
      for each item in section.items
        if item.on = true and first = invalid then first = m.stops.count()
        m.stops.push(m.lines.count())
        m.lines.push({ kind: "option", y: y, h: 72, item: item })
        y = y + 72
      end for
    end if
  end for
  if m.top.hint <> "" then
    hint = words(m.panel, m.top.hint, 24, "Regular", t.label2, 48, 0, 34, { w: 524, lines: 3 })
    h = hint.localBoundingRect().height
    m.lines.push({ kind: "hint", y: y + 26, h: h, text: m.top.hint })
    y = y + 30 + h
  end if
  m.panel.removeChildrenIndex(m.panel.getChildCount(), 0) ' (they were there to be measured)
  m.all = y
  m.see = y ' the height in sight
  if m.see > 880 then m.see = 880
  h = m.see + 84
  m.y = 540 - h / 2
  lift = art(m.panel, "lift-panel", [-110, -80, 840, h + 220])
  lift.opacity = t.lift
  art(m.panel, "panel-" + t.name + ".9", [0, 0, 620, h])
  m.window = put(m.panel, "Group", { translation: [0, 40], clippingRect: [0, -20, 620, m.see + 40] })
  m.sheet = put(m.window, "Group")
  m.nodes = {}
  m.offset = 0
  m.at = -1
  if first = invalid then first = 0
  if m.stops.count() > 0 then stepTo(first) else show()
end sub

sub show()
  for i = 0 to m.lines.count() - 1
    line = m.lines[i]
    key = i.toStr()
    near = line.y + line.h > m.offset - 160 and line.y < m.offset + m.see + 160
    if near and m.nodes[key] = invalid then
      m.nodes[key] = lineOf(line)
      m.sheet.appendChild(m.nodes[key].box)
    else if not near and m.nodes[key] <> invalid then
      m.sheet.removeChild(m.nodes[key].box)
      m.nodes.delete(key)
    end if
  end for
end sub

function lineOf(line as object) as object
  t = ink()
  node = { box: CreateObject("roSGNode", "Group") }
  node.box.translation = [0, line.y]
  if line.kind = "title" then
    words(node.box, line.text, 32, "Bold", t.label, 48, 0, 40, { w: 524 })
  else if line.kind = "rule" then
    put(node.box, "Rectangle", { translation: [48, 0], width: 524, height: 1, color: t.sep })
  else if line.kind = "text" then
    words(node.box, line.text, 27, "Regular", t.label, 48, 0, 39, { w: 524, lines: 60 })
  else if line.kind = "hint" then
    words(node.box, line.text, 24, "Regular", t.label2, 48, 0, 34, { w: 524, lines: 3 })
  else
    item = line.item
    node.box.translation = [24, line.y]
    node.box.scaleRotateCenter = [286, 36]
    node.shadow = art(node.box, "lift-button", [-44, -30, 660, 160])
    node.shadow.opacity = 0
    node.back = shape(node.box, 26, [0, 0, 572, 72], t.focusBg)
    node.back.opacity = 0
    x = 24
    if item.on <> invalid then x = 70
    if item.on = true then node.check = art(node.box, "on", [24, 22, 28, 28], t.label)
    if item.flag <> invalid and item.flag <> "" then
      put(node.box, "Poster", { uri: remote(item.flag), translation: [24, 25], width: 33, height: 22 })
      x = 76
    end if
    weight = "Medium"
    if item.on = true then weight = "SemiBold"
    room = 572 - x - 24
    if item.note <> invalid and item.note <> "" then
      node.note = words(node.box, item.note, 24, "Medium", t.label2, 0, 0, 72)
      w = widthOf(node.note)
      node.note.translation = [548 - w, node.note.translation[1]]
      room = room - w - 18
    end if
    node.text = words(node.box, item.label, 29, weight, t.label, x, 0, 72, { w: room })
  end if
  return node
end function

' ── Focus ───────────────────────────────────────────────

sub stepTo(at as integer)
  t = ink()
  moves = []
  was = invalid
  if m.at >= 0 then was = m.nodes[m.stops[m.at].toStr()]
  if was <> invalid then
    colourOf(was, t.label, t.label2)
    moves.append([[was.box, "scale", [1.0, 1.0]], [was.back, "opacity", 0.0], [was.shadow, "opacity", 0.0]])
  end if
  m.at = at
  line = m.lines[m.stops[at]]
  ' (the title above the first line comes back with it)
  up = line.y - 120
  down = line.y + 72 + 90 - m.see
  offset = m.offset
  if offset > up then offset = up
  if offset < down then offset = down
  m.offset = clamp(offset, 0, m.all - m.see)
  show()
  node = m.nodes[m.stops[at].toStr()]
  if t.dark then soft = "0x4A4A4EFF" else soft = "0xFFFFFFD9"
  colourOf(node, t.focusFg, soft)
  moves.append([[node.box, "scale", [1.03, 1.03]], [node.back, "opacity", 1.0], [node.shadow, "opacity", 1.0], [m.sheet, "translation", [0, -m.offset]]])
  glide("light", 0.14, moves)
end sub

sub colourOf(node as object, text as string, note as string)
  node.text.color = text
  if node.note <> invalid then node.note.color = note
  if node.check <> invalid then node.check.blendColor = text
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or not m.top.open then return false
  if key = "up" or key = "down" then
    way = 1
    if key = "up" then way = -1
    if m.stops.count() = 0 then
      m.offset = clamp(m.offset + way * 240, 0, m.all - m.see)
      show()
      glide("light", 0.2, [[m.sheet, "translation", [0, -m.offset]]])
    else if m.at + way >= 0 and m.at + way < m.stops.count() then
      stepTo(m.at + way)
    end if
  else if key = "OK" and m.stops.count() > 0 then
    m.top.chosen = m.lines[m.stops[m.at]].item
  else if key = "back" or key = "left" or key = "options" or key = "OK" then
    m.top.open = false
    m.top.closed = true
  else
    return false
  end if
  return true
end function
