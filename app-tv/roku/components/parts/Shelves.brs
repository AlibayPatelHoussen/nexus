sub init()
  m.list = put(m.top, "RowList", {
    itemComponentName: "Card", rowTitleComponentName: "RowTitle", drawFocusFeedback: false
    rowFocusAnimationStyle: "floatingFocus", vertFocusAnimationStyle: "fixedFocus"
    itemSize: [1920, 516], itemSpacing: [0, 0], numRows: 4
  })
  m.list.observeField("rowItemFocused", "onFocused")
  m.list.observeField("rowItemSelected", "onChosen")
  m.top.observeField("focusedChild", "onFocusHere")
end sub

' Sizes of a style: the card's picture (w, h), its whole room (room, see Card.brs), the space between two, from the title to the room, the next title
function sizesOf(style as string) as object
  if style = "wide" then return { w: 410, room: 267, space: 32, title: 0, row: 358 }
  if style = "video" then return { w: 380, room: 359, space: 40, title: 9, row: 440 }
  if style = "channel" then return { w: 320, room: 288, space: 34, title: 12, row: 354 }
  if style = "episode" then return { w: 380, room: 330, space: 40, title: 0, row: 356 }
  if style = "zap" then return { w: 256, room: 172, space: 30, title: 0, row: 200 }
  return { w: 250, room: 427, space: 36, title: 6, row: 516 }
end function

sub onRows()
  rows = m.top.rows
  if rows = invalid then return
  heights = []
  items = []
  spaces = []
  offsets = []
  titles = []
  for i = 0 to rows.getChildCount() - 1
    row = rows.getChild(i)
    how = sizesOf(row.look)
    if m.top.sizes <> invalid and m.top.sizes[row.look] <> invalid then how.append(m.top.sizes[row.look])
    heights.push(how.row)
    items.push([how.w, how.room])
    spaces.push([how.space, 0])
    offsets.push([m.top.left, how.title])
    titles.push(row.title <> "")
  end for
  if heights.count() = 0 then return
  back = placeOf(m.top.focused) ' the page read again: the focus stays on its card
  m.list.setFields({
    itemSize: [m.top.wide, 516], rowHeights: heights, rowItemSize: items, rowItemSpacing: spaces, rowLabelOffset: offsets, showRowLabel: titles
    focusXOffset: [m.top.left]
  })
  m.list.content = rows
  if back <> invalid then m.list.jumpToRowItem = back
end sub

' Where a card is now, by its shelf and its title
function placeOf(was as dynamic) as dynamic
  if was = invalid or was.shelf = invalid then return invalid
  for r = 0 to m.top.rows.getChildCount() - 1
    row = m.top.rows.getChild(r)
    if row.shelf <> invalid and row.shelf.id = was.shelf.id then
      for c = 0 to row.getChildCount() - 1
        if row.getChild(c).card.id = was.card.id then return [r, c]
      end for
      last = row.getChildCount() - 1
      if was.col < last then last = was.col
      if last >= 0 then return [r, last]
    end if
  end for
  return invalid
end function

sub onAt()
  if m.top.at.count() = 2 then m.list.jumpToRowItem = m.top.at
end sub

function cardAt(place as object) as dynamic
  if place = invalid or place.count() < 2 or m.top.rows = invalid then return invalid
  row = m.top.rows.getChild(place[0])
  if row = invalid then return invalid
  child = row.getChild(place[1])
  if child = invalid then return invalid
  return { card: child.card, look: child.look, shelf: row.shelf, row: place[0], col: place[1] }
end function

sub onFocused()
  found = cardAt(m.list.rowItemFocused)
  if found = invalid then return
  if m.top.row <> found.row then m.top.row = found.row
  m.top.focused = found
end sub

sub onChosen()
  found = cardAt(m.list.rowItemSelected)
  if found <> invalid then m.top.chosen = found
end sub

sub onFocusHere()
  if m.top.hasFocus() then m.list.setFocus(true)
end sub
