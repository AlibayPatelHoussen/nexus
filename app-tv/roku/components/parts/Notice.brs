sub init()
  m.top.observeField("focusedChild", "onFocusHere")
end sub

sub draw()
  t = ink()
  m.top.removeChildrenIndex(m.top.getChildCount(), 0)
  x = m.top.middle - 500
  title = words(m.top, m.top.title, 46, "Bold", t.label, x, 400, 56, { w: 1000, align: "center", lines: 2 })
  y = title.translation[1] + title.localBoundingRect().height + 14
  message = words(m.top, m.top.message, 29, "Regular", t.label2, x, y, 42, { w: 1000, align: "center", lines: 4 })
  y = message.translation[1] + message.localBoundingRect().height + 40
  m.buttons = invalid
  if m.top.button = "" then return
  m.buttons = put(m.top, "Buttons", { over: false, gap: 24 })
  items = [{ id: "ok", label: m.top.button }]
  if m.top.other <> "" then items.push({ id: "other", label: m.top.other })
  m.buttons.items = items
  m.buttons.translation = [m.top.middle - m.buttons.wide / 2, y]
  m.buttons.observeField("chosen", "onChosen")
end sub

sub onChosen()
  m.top.chosen = m.buttons.chosen
end sub

sub onFocusHere()
  if m.top.hasFocus() and m.buttons <> invalid then m.buttons.setFocus(true)
end sub
