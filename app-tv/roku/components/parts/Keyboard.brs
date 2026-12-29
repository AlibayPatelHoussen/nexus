sub init()
  m.at = 0
  m.places = []
  m.top.observeField("focusedChild", "onFocusHere")
end sub

sub draw()
  t = ink()
  m.top.removeChildrenIndex(m.top.getChildCount(), 0)
  shape(m.top, 42, [0, 0, 586, 84], t.fill)
  art(m.top, m.top.icon, [32, 26.5, 31, 31], t.label2)
  m.typed = words(m.top, "", 32, "SemiBold", t.label, 83, 0, 84)
  m.typed.leadingEllipsis = true
  m.hint = words(m.top, m.top.hint, 30, "Medium", t.label2, 83, 0, 84, { w: 470 })
  m.caret = put(m.top, "Rectangle", { translation: [84, 23], width: 3, height: 38, color: "0x0091FFFF" })
  ' The voice of the remote control writes here (nothing of it is seen)
  m.voice = put(m.top, "VoiceTextEditBox", { voiceEnabled: true, maxTextLength: 60, width: 586, opacity: 0 })
  m.voice.observeField("text", "onVoice")
  m.top.speaks = m.voice.voiceEnabled ' (Roku refuses it where its voice service does not exist)
  m.places = []
  keys = m.top.keys
  for i = 0 to keys.count() - 1
    addKey(keys[i], keys[i], [(i mod 6) * 100, 120 + (i \ 6) * 94, 86, 80], 33)
  end for
  y = 120 + ((keys.count() + 5) \ 6) * 94
  for i = 0 to m.top.low.count() - 1
    addKey(m.top.low[i].id, m.top.low[i].label, [i * 300, y, 286, 80], 27)
  end for
  m.lines = (keys.count() + 5) \ 6
  ' The key under the focus, drawn once and moved
  m.cursor = put(m.top, "Group", { visible: false })
  m.shadow = art(m.cursor, "lift-key", [-44, -30, 174, 168])
  m.face = shape(m.cursor, 24, [0, 0, 86, 80], t.focusBg)
  m.name = words(m.cursor, "", 33, "SemiBold", t.focusFg, 0, 0, 80, { w: 86, align: "center" })
  onText()
  onFocusHere()
end sub

sub addKey(id as string, label as string, place as object, size as integer)
  t = ink()
  shape(m.top, 24, place, t.fill)
  words(m.top, label, size, "SemiBold", t.label, place[0], place[1], 80, { w: place[2], align: "center" })
  m.places.push({ id: id, label: label, place: place, size: size })
end sub

sub onText()
  if m.typed = invalid then return
  m.typed.width = 0
  m.typed.text = m.top.text
  w = widthOf(m.typed)
  if w > 470 then
    w = 470
    m.typed.width = 470
  end if
  if m.top.text = "" then w = 0
  m.caret.translation = [84 + w, 23]
  m.hint.visible = m.top.text = ""
end sub

sub onVoice()
  if m.voice.text <> "" then m.top.text = lcase(m.voice.text)
end sub

sub onFocusHere()
  if m.cursor = invalid then return
  m.cursor.visible = m.top.isInFocusChain()
  if m.cursor.visible then light()
end sub

sub light()
  key = m.places[m.at]
  at = key.place
  m.face.width = at[2]
  shadow = "pkg:/images/lift-key.png"
  if at[2] > 100 then shadow = "pkg:/images/lift-button.png"
  m.shadow.setFields({ uri: shadow, width: at[2] + 88 })
  m.name.setFields({ text: key.label, width: at[2], font: face("SemiBold", key.size), translation: [0, 40 - key.size * 0.605] })
  m.cursor.setFields({ translation: [at[0], at[1]], scaleRotateCenter: [at[2] / 2, 40], scale: [1.0, 1.0] })
  grow = 1.12
  if at[2] > 100 then grow = 1.05
  glide("light", 0.1, [[m.cursor, "scale", [grow, grow]]])
end sub

sub stepTo(index as integer)
  m.at = index
  light()
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  n = m.top.keys.count()
  low = m.at >= n
  column = m.at mod 6
  if key = "left" then
    if low and m.at > n then
      stepTo(m.at - 1)
      return true
    else if not low and column > 0 then
      stepTo(m.at - 1)
      return true
    end if
  else if key = "right" then
    if low and m.at < m.places.count() - 1 then
      stepTo(m.at + 1)
      return true
    else if not low and column < 5 and m.at < n - 1 then
      stepTo(m.at + 1)
      return true
    end if
  else if key = "up" then
    if low then
      stepTo((m.lines - 1) * 6 + 1 + 3 * (m.at - n))
      return true
    else if m.at >= 6 then
      stepTo(m.at - 6)
      return true
    end if
  else if key = "down" then
    if low then return false
    if m.at + 6 < n then
      stepTo(m.at + 6)
    else
      below = n
      if column > 2 then below = n + 1
      stepTo(below)
    end if
    return true
  else if key = "OK" then
    typed(m.places[m.at].id)
    return true
  else if key = "replay" then ' ↺ on the remote control erases
    typed("erase")
    return true
  end if
  return false
end function

sub typed(id as string)
  if id = "erase" then
    m.top.text = m.top.text.left(m.top.text.len() - 1)
  else if id = "space" then
    if m.top.text <> "" and m.top.text.right(1) <> " " then m.top.text = m.top.text + " "
  else if m.at < m.top.keys.count() then
    m.top.text = m.top.text + id
  else
    m.top.chosen = id
  end if
end sub
