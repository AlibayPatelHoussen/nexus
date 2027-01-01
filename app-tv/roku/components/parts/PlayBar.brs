sub init()
  m.track = put(m.top, "Group", { id: "track" })
  shape(m.track, 6, [96, 876, 1728, 12], "0xFFFFFF4D")
  m.done = shape(m.top, 6, [96, 876, 12, 12], "0xFFFFFFFF")
  m.knob = put(m.top, "Group", { translation: [96, 882] })
  art(m.knob, "lift-round", [-44, -40, 88, 88]).opacity = 0.5
  shape(m.knob, 16, [-16, -16, 32, 32], "0xFFFFFFFF")
  m.pause = art(m.top, "pause", [0, 911, 24, 24])
  m.time = words(m.top, "", 28, "SemiBold", "0xFFFFFFFF", 96, 904, 36)
  m.left = words(m.top, "", 26, "Medium", "0xFFFFFFE6", 1824, 904, 34)
  ' While a moment is being chosen (seen through the rest of the time: a hidden text may have no width)
  m.hint = words(m.top, "OK pour y aller", 26, "Medium", "0xFFFFFFE6", 96, 905, 34)
  m.hint.opacity = 0
  ' Two pictures: the last one stays until the next is there
  m.view = put(m.top, "Group", { visible: false })
  m.frame = shape(m.view, 24, [0, 0, 100, 100], "0xFFFFFFFF")
  m.on = put(m.view, "Poster", { opacity: 0 })
  m.coming = put(m.view, "Poster", { opacity: 0 })
  m.on.observeField("loadStatus", "onPicture")
  m.coming.observeField("loadStatus", "onPicture")
  onPictures()
  m.breath = CreateObject("roSGNode", "Animation")
  m.breath.setFields({ duration: 1.8, repeat: true, easeFunction: "inOutQuad" })
  part = m.breath.createChild("FloatFieldInterpolator")
  part.setFields({ key: [0.0, 0.5, 1.0], keyValue: [1.0, 0.4, 1.0], fieldToInterp: "track.opacity" })
  m.top.appendChild(m.breath)
  draw()
end sub

sub draw()
  at = m.top.at
  total = m.top.total
  part = 0.0
  if total > 0 then part = clamp(at / total, 0, 1)
  x = 96 + 1728 * part
  m.done.width = clamp(x - 96, 12, 1728)
  m.knob.translation = [x, 882]
  if m.top.note <> "" then
    m.left.text = m.top.note
  else if total > 0 then
    m.left.text = Chr(8722) + stamp(total - at) + " · fin à " + hourAt(nowSeconds() + Int(total - at))
  else
    m.left.text = ""
  end if
  ' The time follows the playhead, never under what is written at the right
  m.time.text = stamp(at)
  w = widthOf(m.time)
  edge = 1824.0
  if m.left.text <> "" then
    wide = widthOf(m.left)
    m.left.translation = [1824 - wide, m.left.translation[1]]
    edge = 1824 - wide - 36
  end if
  if m.top.jumping then
    m.hint.opacity = 1
    edge = edge - 18 - widthOf(m.hint)
  else
    m.hint.opacity = 0
  end if
  spot = clamp(x - w / 2, 96, edge - w)
  m.pause.visible = m.top.paused and not m.top.jumping
  if m.pause.visible then
    if spot < 128 then spot = 128
    m.pause.translation = [spot - 32, 910]
  end if
  m.time.translation = [spot, m.time.translation[1]]
  m.hint.translation = [spot + w + 18, m.hint.translation[1]]
  preview(x, at)
end sub

sub onLit()
  size = 1.0
  if not m.top.lit then size = 0.55
  glide("knob", 0.16, [[m.knob, "scale", [size, size]]])
end sub

' (a moment can be chosen meanwhile)
sub onWaiting()
  still = m.top.waiting and not m.top.jumping
  m.knob.visible = not still
  m.done.visible = not still
  m.time.visible = not still
  if still then
    m.breath.control = "start"
  else
    m.breath.control = "stop"
    m.track.opacity = 1
  end if
  draw()
end sub

' ── The picture of the moment ───────────────────────────

sub onPictures()
  m.shown = -1
  m.asked = -1
  m.wanted = -1
  m.view.visible = false
end sub

sub preview(x as float, at as float)
  how = m.top.pictures
  if not m.top.jumping or how = invalid or how.ready <> true then
    m.view.visible = false
    return
  end if
  w = how.width
  h = how.height
  m.view.translation = [clamp(x - w / 2, 96, 1824 - w), 848 - h]
  if m.frame.width <> w + 8 or m.frame.height <> h + 8 then
    m.frame.setFields({ translation: [-4, -4], width: w + 8, height: h + 8 })
    for each poster in [m.on, m.coming]
      poster.setFields({ width: w, height: h })
    end for
  end if
  m.wanted = Int(clamp(Int(at / how.interval + 0.5), 0, how.count - 1))
  m.view.visible = m.shown >= 0
  if m.asked < 0 and m.wanted <> m.shown then fetch()
end sub

' One at a time: a held key goes faster than pictures come
sub fetch()
  m.asked = m.wanted
  uri = m.top.pictures.url + m.wanted.toStr()
  if m.coming.uri = uri and m.coming.loadStatus = "ready" then arrived() else m.coming.uri = uri
end sub

sub onPicture(event as object)
  if m.asked < 0 or not event.getRoSGNode().isSameNode(m.coming) then return
  if event.getData() = "ready" then
    arrived()
  else if event.getData() = "failed" then
    m.asked = -1
  end if
end sub

sub arrived()
  was = m.on
  m.on = m.coming
  m.coming = was
  m.on.opacity = 1
  m.coming.opacity = 0
  m.view.appendChild(m.on)
  m.shown = m.asked
  m.asked = -1
  m.view.visible = m.top.jumping
  if m.wanted <> m.shown then fetch()
end sub
