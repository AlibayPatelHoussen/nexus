sub init()
  m.text = words(m.top, "", 27, "Medium", m.top.colour, 0, 0, 36)
  m.star = art(m.top, "star", [0, 6, 23, 23], m.top.colour)
  m.rating = words(m.top, "", 27, "Medium", m.top.colour, 0, 0, 36)
  m.star.visible = false
end sub

sub onText()
  m.text.text = m.top.text
  m.rating.text = m.top.rating
  m.star.visible = m.top.rating <> ""
  x = 0
  if m.top.text <> "" then x = widthOf(m.text) + 14
  m.star.translation = [x, 6]
  m.rating.translation = [x + 31, m.rating.translation[1]]
end sub

sub onColour()
  m.text.color = m.top.colour
  m.rating.color = m.top.colour
  m.star.blendColor = m.top.colour
end sub
