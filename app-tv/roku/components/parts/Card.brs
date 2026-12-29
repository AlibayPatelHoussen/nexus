' The picture grows with the focus: `pad` above and below it is the room for that (a list cuts what leaves its rows)

sub init()
  m.look = ""
  m.amount = 0.0
end sub

sub onSize()
  onContent()
end sub

' Per look: the room above, the texts under the picture, the round corners, how much it grows
function lookOf(name as string) as object
  if name = "poster" then return { pad: 26, under: 26, r: 20, grow: 1.1 }
  if name = "wide" then return { pad: 18, under: 18, r: 22, grow: 1.08 }
  if name = "channel" then return { pad: 14, under: 94, r: 22, grow: 1.08 }
  if name = "zap" then return { pad: 14, under: 14, r: 22, grow: 1.08 }
  if name = "video" then return { pad: 17, under: 128, r: 22, grow: 1.08 }
  return { pad: 17, under: 99, r: 22, grow: 1.08 } ' episode
end function

sub onContent()
  content = m.top.itemContent
  if content = invalid or m.top.width = 0 or m.top.height = 0 then return
  look = content.look
  shown = look
  if look = "more" then look = content.getParent().look
  size = m.top.width.toStr() + "x" + m.top.height.toStr()
  if m.look <> shown or m.size <> size then build(look, shown, size)
  fill(content.card)
end sub

sub build(look as string, shown as string, size as string)
  m.top.removeChildrenIndex(m.top.getChildCount(), 0)
  m.look = shown
  m.size = size
  m.how = lookOf(look)
  m.w = m.top.width
  m.h = m.top.height - m.how.pad - m.how.under
  m.ring = invalid
  t = ink()
  m.box = put(m.top, "Group", { translation: [0, m.how.pad], scaleRotateCenter: [m.w / 2, m.h / 2] })
  m.behind = put(m.box, "Group")
  back = t.surface
  if look = "channel" then back = t.plate
  if look = "zap" then back = "0x38383CF0"
  if shown = "more" then back = t.fill
  m.plate = shape(m.box, m.how.r, [0, 0, m.w, m.h], back)
  if shown = "more" then
    art(m.box, "more", [m.w / 2 - 20, m.h / 2 - 44, 40, 40], t.label)
    m.name = words(m.box, "", 27, "SemiBold", t.label, 0, m.h / 2 + 8, 36, { w: m.w, align: "center" })
  else if look = "channel" or look = "zap" then
    w = m.w * 0.68
    h = m.h * 0.58
    m.picture = put(m.box, "Poster", { translation: [(m.w - w) / 2, (m.h - h) / 2], width: w, height: h, loadDisplayMode: "scaleToFit" })
    m.alone = words(m.box, "", 26, "SemiBold", t.label, 20, m.h / 2 - 34, 32, { w: m.w - 40, align: "center", lines: 2 })
    m.heart = art(m.box, "heart", [m.w - 39, 14, 25, 25], t.heart)
  else
    m.picture = put(m.box, "Poster", { width: m.w, height: m.h })
    m.alone = words(m.box, "", 26, "SemiBold", t.label2, 20, m.h / 2 - 50, 32, { w: m.w - 40, align: "center", lines: 4 })
  end if
  if shown = "wide" then
    art(m.box, "shade-410", [0, 0, m.w, m.h])
    m.name = words(m.box, "", 26, "SemiBold", "0xFFFFFFFF", 22, 0, 32, { w: m.w - 44 })
    m.line = words(m.box, "", 23, "Medium", "0xFFFFFFDB", 22, 0, 30, { w: m.w - 44 })
  end if
  if shown = "wide" or shown = "episode" or shown = "video" then
    inset = 20
    if shown = "wide" then inset = 22
    m.track = shape(m.box, 3, [inset, m.h - inset - 6, m.w - 2 * inset, 6], "0xFFFFFF5C")
    m.done = shape(m.box, 3, [inset, m.h - inset - 6, 6, 6], "0xFFFFFFFF")
  end if
  if shown = "episode" then m.seen = art(m.box, "seen", [m.w - 56, 14, 42, 42])
  m.front = put(m.box, "Group")
  m.under = put(m.top, "Group", { translation: [0, m.how.pad + m.h] })
  if shown = "channel" then
    m.dot = art(m.under, "dot", [0, 24, 12, 12], t.green)
    m.name = words(m.under, "", 26, "SemiBold", t.label, 24, 14, 32, { w: m.w - 24 })
    m.line = words(m.under, "", 23, "Regular", t.label2, 0, 48, 30, { w: m.w })
  else if shown = "episode" or shown = "video" then
    m.line = words(m.under, "", 23, "Medium", t.label2, 0, 16, 30, { w: m.w })
    lines = 1
    if shown = "video" then lines = 2
    m.name = words(m.under, "", 27, "SemiBold", t.label, 0, 46, 35, { w: m.w, lines: lines })
  end if
  m.amount = -1.0
  show(amountNow())
end sub

sub fill(card as object)
  if card = invalid then return
  if m.look = "more" then
    m.name.text = card.title
    return
  end if
  picture = card.poster
  if m.look = "wide" or m.look = "video" then picture = card.wide
  if m.look = "episode" then picture = card.still
  if m.look = "channel" or m.look = "zap" then picture = card.logo
  if picture = invalid then picture = ""
  m.picture.uri = picture
  if picture = "" then m.alone.text = card.title else m.alone.text = ""
  if m.look = "channel" or m.look = "zap" then m.heart.visible = card.favorite = true and m.look = "channel"
  if m.look = "channel" then
    m.name.text = card.title
    m.line.text = card.sub
    m.dot.visible = card.status = "online"
    x = 24
    if card.status <> "online" then x = 0
    m.name.setFields({ translation: [x, m.name.translation[1]], width: m.w - x })
  else if m.look = "episode" then
    m.name.text = card.title
    m.line.text = card.line
    m.seen.visible = card.watched = true
    m.picture.opacity = 1.0
    if card.watched = true then m.picture.opacity = 0.72
  else if m.look = "video" then
    m.name.text = card.title
    m.line.text = textOf(card.sub)
  else if m.look = "wide" then
    m.name.text = card.title
    m.line.text = textOf(card.sub)
    bottom = m.h - 22
    if card.progress <> invalid then bottom = bottom - 18
    m.name.translation = [22, bottom - 64 + 0.3]
    m.line.translation = [22, bottom - 30 + 1.1]
  end if
  if m.track <> invalid then
    going = card.progress <> invalid and card.progress > 0 and card.watched <> true
    m.track.visible = going
    m.done.visible = going
    if going then m.done.width = clamp(m.track.width * card.progress, 6, m.track.width)
  end if
end sub

function textOf(value as dynamic) as string
  if value = invalid then return ""
  return value
end function

' ── Focus ───────────────────────────────────────────────

function amountNow() as float
  if not m.top.rowListHasFocus and not m.top.gridHasFocus then return 0.0
  if m.top.rowListHasFocus and m.top.rowFocusPercent < m.top.focusPercent then return m.top.rowFocusPercent
  return m.top.focusPercent
end function

sub onFocus()
  if m.box <> invalid then show(amountNow())
end sub

sub onListFocus()
  if m.box = invalid then return
  amount = amountNow()
  if amount = m.amount then return
  if amount > 0 then dressUp()
  if m.ring = invalid then return
  m.amount = amount
  grow = 1 + (m.how.grow - 1) * amount
  glide("focus", 0.16, [[m.box, "scale", [grow, grow]], [m.behind, "opacity", amount], [m.front, "opacity", amount], [m.under, "translation", [0, m.how.pad + m.h + 9 * amount]]])
end sub

sub show(amount as float)
  if amount = m.amount then return
  m.amount = amount
  if amount > 0 then dressUp()
  if m.glides <> invalid and m.glides.focus <> invalid then m.glides.focus.control = "stop"
  grow = 1 + (m.how.grow - 1) * amount
  m.box.scale = [grow, grow]
  m.behind.opacity = amount
  m.front.opacity = amount
  m.under.translation = [0, m.how.pad + m.h + 9 * amount]
end sub

' The ring, the shadow and the light of the focused card, made the first time it is focused
sub dressUp()
  if m.ring <> invalid then return
  t = ink()
  lift = art(m.behind, "lift-" + m.w.toStr(), [-90, -56, m.w + 180, m.h + 180])
  lift.opacity = t.lift
  m.ring = art(m.behind, "ring-" + m.how.r.toStr() + ".9", [-5, -5, m.w + 10, m.h + 10], t.ring)
  if m.look <> "more" then art(m.front, "sheen-" + m.w.toStr(), [0, 0, m.w, m.h])
end sub
