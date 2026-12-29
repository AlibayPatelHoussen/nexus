sub init()
  m.window = put(m.top, "Group")
  m.sheet = put(m.window, "Group")
  m.at = 0
  m.first = 0 ' the line at the top
  m.lines = {} ' the lines in sight and their neighbours: { row, box, cards }
  m.spare = []
  m.top.observeField("focusedChild", "onFocusHere")
end sub

sub onCards()
  how = m.top.how
  m.step = how.room + how.y
  m.see = int((1080 - m.top.translation[1]) / m.step) ' whole lines on the screen
  if m.see < 1 then m.see = 1
  m.window.clippingRect = [-100, 0, 2020, 1080]
  fill()
  onFocusHere()
  m.top.focused = m.at
end sub

function lastRow() as integer
  return int((m.top.cards.getChildCount() - 1) / m.top.how.n)
end function

' ── Lines, used again when they leave the screen ────────

sub fill()
  here = m.top.isInFocusChain()
  for each key in m.lines.keys()
    line = m.lines[key]
    if line.row < m.first - 1 or line.row > m.first + m.see + 1 then
      line.box.visible = false
      m.spare.push(line)
      m.lines.delete(key)
    end if
  end for
  for row = m.first - 1 to m.first + m.see + 1
    if row >= 0 and row <= lastRow() then
      line = m.lines[row.toStr()]
      if line = invalid then
        line = m.spare.pop()
        if line = invalid then line = { box: put(m.sheet, "Group"), cards: [] }
        line.row = row
        line.count = 0
        line.box.translation = [0, row * m.step]
        line.box.visible = true
        m.lines[row.toStr()] = line
      end if
      fillLine(line, here)
    end if
  end for
end sub

sub fillLine(line as object, here as boolean)
  how = m.top.how
  if line.count = how.n then return
  for i = line.count to how.n - 1
    content = m.top.cards.getChild(line.row * how.n + i)
    card = line.cards[i]
    if content <> invalid then
      if card = invalid then
        card = put(line.box, "Card", { translation: [i * (how.w + how.x), 0], width: how.w, height: how.room })
        line.cards.push(card)
      end if
      card.setFields({ focusPercent: 0, gridHasFocus: here, itemContent: content, visible: true })
      line.count = i + 1
    else if card <> invalid then
      card.visible = false
    end if
  end for
end sub

' ── Focus ───────────────────────────────────────────────

sub onFocusHere()
  if m.top.cards = invalid then return
  here = m.top.isInFocusChain()
  if not here then never("hold")
  for each key in m.lines
    for each card in m.lines[key].cards
      card.gridHasFocus = here
    end for
  end for
  lit = cardOf(m.at)
  if lit <> invalid then lit.focusPercent = 1
end sub

function cardOf(at as integer) as dynamic
  n = m.top.how.n
  line = m.lines[int(at / n).toStr()]
  if line = invalid then return invalid
  return line.cards[at mod n]
end function

sub aim(at as integer, seconds as float)
  m.at = at
  row = int(at / m.top.how.n)
  ' The line looked at is the first one, except at the end: the last lines fill the screen
  m.first = lastRow() - m.see + 1
  if m.first > row then m.first = row
  if m.first < 0 then m.first = 0
  fill()
  moves = [[m.sheet, "translation", [0, -m.first * m.step]]]
  lit = cardOf(at)
  for each key in m.lines
    for each card in m.lines[key].cards
      if card.focusPercent > 0 and not card.isSameNode(lit) then moves.push([card, "focusPercent", 0.0])
    end for
  end for
  moves.push([lit, "focusPercent", 1.0])
  glide("move", seconds, moves)
  m.top.focused = at
end sub

' Where a key leads; the same place when there is nothing there
function placeOf(key as string) as integer
  n = m.top.how.n
  last = m.top.cards.getChildCount() - 1
  at = m.at
  if key = "right" and at mod n < n - 1 then at = at + 1
  if key = "left" and at mod n > 0 then at = at - 1
  if key = "up" then at = at - n
  if key = "down" then at = at + n
  if key = "fastforward" then at = at + n * m.see
  if key = "rewind" then at = at - n * m.see
  if at < 0 then at = m.at mod n
  if at > last then
    if key = "right" or int(m.at / n) = lastRow() then return m.at
    at = last
  end if
  return at
end function

sub again()
  at = placeOf(m.held)
  if at = m.at then return
  aim(at, 0.1)
  later("hold", 0.11, "again")
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if m.top.cards = invalid then return false
  if not press then
    never("hold")
    return false
  end if
  if key = "OK" then
    m.top.chosen = m.at
    return true
  end if
  at = placeOf(key)
  if at = m.at then return key = "right" or key = "down"
  aim(at, 0.2)
  m.held = key
  later("hold", 0.4, "again")
  return true
end function
