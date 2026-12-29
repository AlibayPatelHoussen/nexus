sub init()
  m.all = []
  m.top.observeField("focusedChild", "onFocusHere")
end sub

' Over a picture the button under the focus is white, whatever the appearance
function focusInk() as object
  if m.top.over then return { back: "0xFFFFFFFF", text: "0x111113FF" }
  return { back: ink().focusBg, text: ink().focusFg }
end function

sub draw()
  t = ink()
  m.top.removeChildrenIndex(m.top.getChildCount(), 0)
  m.all = []
  m.lit = invalid
  x = 0
  for each item in m.top.items
    b = { id: item.id, tone: item.tone }
    b.box = put(m.top, "Group", { translation: [x, 0] })
    b.shadow = put(b.box, "Group", { opacity: 0 })
    round = item.round = true
    b.text = invalid
    w = 72
    pad = 38
    if not round then
      if item.pad <> invalid then pad = item.pad
      b.text = words(b.box, item.label, 28, "SemiBold", "0xFFFFFFFF", pad, 0, 72)
      side = pad
      if item.icon <> invalid and item.icon <> "" then side = pad + 41
      b.text.translation = [side, b.text.translation[1]]
      w = side + widthOf(b.text) + pad
    end if
    b.back = invalid
    if m.top.over then
      b.back = art(b.box, "over.9", [0, 0, w, 72])
    else
      colour = t.button ' (a picture may be behind)
      if item.tone = "red" then colour = "0xFF453A2E"
      b.back = shape(b.box, 36, [0, 0, w, 72], colour)
    end if
    b.front = shape(b.box, 36, [0, 0, w, 72], focusInk().back)
    b.front.opacity = 0
    b.icon = invalid
    if item.icon <> invalid and item.icon <> "" then
      if round then b.icon = art(b.box, "r-" + item.icon, [20.5, 20.5, 31, 31]) else b.icon = art(b.box, "b-" + item.icon, [pad, 22.5, 27, 27])
    end if
    if b.text <> invalid then b.box.appendChild(b.text) ' above the shapes
    b.box.scaleRotateCenter = [w / 2, 36]
    b.w = w
    m.all.push(b)
    paint(b, false)
    x = x + w + m.top.gap
  end for
  m.top.wide = x - m.top.gap
  if m.top.index >= m.all.count() then m.top.index = 0
  onFocusHere()
end sub

sub paint(b as object, focused as boolean)
  t = ink()
  colour = t.label
  if m.top.over then colour = "0xFFFFFFFF"
  if b.tone = "red" then colour = t.red
  if focused then colour = focusInk().text
  if b.text <> invalid then b.text.color = colour
  if b.icon <> invalid then b.icon.blendColor = colour
end sub

sub onFocusHere()
  lit = invalid
  if m.top.isInFocusChain() and m.all.count() > m.top.index then lit = m.all[m.top.index]
  if m.lit = invalid and lit = invalid then return
  moves = []
  if m.lit <> invalid and (lit = invalid or lit.id <> m.lit.id) then
    paint(m.lit, false)
    moves.append([[m.lit.box, "scale", [1.0, 1.0]], [m.lit.front, "opacity", 0.0], [m.lit.shadow, "opacity", 0.0]])
  end if
  if lit <> invalid and (m.lit = invalid or lit.id <> m.lit.id) then
    paint(lit, true)
    if lit.shadow.getChildCount() = 0 then
      shadow = "lift-button"
      if lit.w = 72 then shadow = "lift-round"
      art(lit.shadow, shadow, [-44, -26, lit.w + 88, 160])
    end if
    moves.append([[lit.box, "scale", [1.07, 1.07]], [lit.front, "opacity", 1.0], [lit.shadow, "opacity", 1.0]])
  end if
  m.lit = lit
  if moves.count() > 0 then glide("focus", 0.16, moves)
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  if key = "left" and m.top.index > 0 then
    m.top.index = m.top.index - 1
    return true
  else if key = "right" and m.top.index < m.all.count() - 1 then
    m.top.index = m.top.index + 1
    return true
  else if key = "OK" and m.all.count() > 0 then
    m.top.chosen = m.all[m.top.index].id
    return true
  end if
  return false
end function
