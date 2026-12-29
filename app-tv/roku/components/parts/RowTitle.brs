sub init()
  m.title = words(m.top, "", 32, "Bold", ink().label, 0, 0, 40)
  m.flag = invalid
end sub

sub onContent()
  if m.top.content = invalid then return
  shelf = m.top.content.shelf
  if shelf = invalid then return
  m.title.text = shelf.title
  hasFlag = shelf.flag <> invalid and shelf.flag <> ""
  if hasFlag and m.flag = invalid then m.flag = put(m.top, "Poster", { translation: [0, 9], width: 33, height: 22 })
  if m.flag <> invalid then
    m.flag.visible = hasFlag
    if hasFlag then m.flag.uri = shelf.flag
  end if
  x = 0
  if hasFlag then x = 49
  m.title.translation = [x, m.title.translation[1]]
end sub
