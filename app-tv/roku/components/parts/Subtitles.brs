sub init()
  m.lines = put(m.top, "Group", { translation: [0, 976] })
  onCues()
end sub

sub onCues()
  m.cues = m.top.cues ' (read once: a field is copied each time)
  m.now = -1
  clear()
  onAt()
end sub

sub onBottom()
  x = 0
  if m.top.beside then x = -326
  glide("move", 0.2, [[m.lines, "translation", [x, m.top.bottom]]])
end sub

sub onBeside()
  onBottom()
  m.now = -1
  clear()
  onAt()
end sub

sub onAt()
  if m.cues = invalid or m.cues.count() = 0 then return
  at = m.top.at
  if m.now >= 0 and at >= m.cues[m.now][0] and at < m.cues[m.now][1] then return
  ' The last one that has begun
  low = 0
  high = m.cues.count() - 1
  while low < high
    middle = Int((low + high + 1) / 2)
    if m.cues[middle][0] <= at then low = middle else high = middle - 1
  end while
  found = -1
  if m.cues[low][0] <= at and at < m.cues[low][1] then found = low
  if found = m.now then return
  m.now = found
  clear()
  if found >= 0 then write(m.cues[found][2])
end sub

sub clear()
  m.lines.removeChildrenIndex(m.lines.getChildCount(), 0)
end sub

' Each line on its own plate, from the bottom up
sub write(text as string)
  parts = text.split(Chr(10))
  most = 1500
  if m.top.beside then most = 1100
  y = 0
  for i = parts.count() - 1 to 0 step -1
    plate = shape(m.lines, 10, [0, 0, 100, 66], "0x0000009E")
    label = words(m.lines, parts[i], 44, "SemiBold", "0xFFFFFFFF", 0, 0, 58)
    w = widthOf(label)
    h = 58
    if w > most then
      m.lines.removeChild(label)
      w = most
      label = words(m.lines, parts[i], 44, "SemiBold", "0xFFFFFFFF", 0, 0, 58, { w: w, align: "center", lines: 3 })
      h = label.localBoundingRect().height + 5
    end if
    y = y - h - 8
    label.translation = [960 - w / 2, y + 4 + 2.4]
    plate.setFields({ translation: [960 - w / 2 - 18, y], width: w + 36, height: h + 8 })
  end for
end sub
