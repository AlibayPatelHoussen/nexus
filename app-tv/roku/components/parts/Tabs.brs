sub init()
  m.all = []
  m.at = 0
  m.line = put(m.top, "Group")
  m.top.observeField("focusedChild", "onFocusHere")
end sub

sub draw()
  m.line.removeChildrenIndex(m.line.getChildCount(), 0)
  m.line.translation = [0, 0]
  m.all = []
  x = 0
  for each item in m.top.items
    pill = { id: item.id, x: x, box: put(m.line, "Group", { translation: [x, 0] }) }
    pill.back = shape(pill.box, 28, [0, 0, 56, 56], "0x00000000")
    pill.text = words(pill.box, item.label, 26, "SemiBold", "0xFFFFFFFF", 30, 0, 56)
    pill.w = widthOf(pill.text) + 60
    pill.back.width = pill.w
    pill.box.scaleRotateCenter = [pill.w / 2, 28]
    m.all.push(pill)
    x = x + pill.w + 14
  end for
  paint()
end sub

sub paint()
  t = ink()
  focused = m.top.isInFocusChain()
  for i = 0 to m.all.count() - 1
    pill = m.all[i]
    if pill.id = m.top.current and not focused then m.at = i
    lit = focused and i = m.at
    if lit then
      pill.back.blendColor = t.focusBg
      pill.text.color = t.focusFg
    else if pill.id = m.top.current then
      pill.back.blendColor = t.pill
      pill.text.color = t.label
    else
      pill.back.blendColor = "0x00000000"
      pill.text.color = t.label2
    end if
    if lit then pill.box.scale = [1.06, 1.06] else pill.box.scale = [1.0, 1.0]
  end for
  if m.all.count() = 0 then return
  ' The one under the focus stays in sight
  pill = m.all[m.at]
  x = m.line.translation[0]
  if pill.x + pill.w + x > m.top.wide then x = m.top.wide - pill.x - pill.w
  if pill.x + x < 0 then x = -pill.x
  if x <> m.line.translation[0] then glide("slide", 0.2, [[m.line, "translation", [x, 0]]])
end sub

sub onFocusHere()
  paint()
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  way = 0
  if key = "left" then way = -1
  if key = "right" then way = 1
  if way <> 0 and m.at + way >= 0 and m.at + way < m.all.count() then
    m.at = m.at + way
    paint()
    later("choose", 0.4, "choose")
    return true
  else if key = "OK" then
    choose()
    return true
  end if
  return key = "right"
end function

sub choose()
  never("choose")
  if m.all[m.at].id <> m.top.current then m.top.chosen = m.all[m.at].id
end sub
