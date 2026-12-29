sub init()
  t = ink()
  m.top.menu = "recherche"
  m.top.clock = t.label
  m.keyboard = put(m.top, "Keyboard", { translation: [184, 92], hint: "Film, série, chaîne…" })
  m.keyboard.keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]
  m.keyboard.low = [{ id: "space", label: "espace" }, { id: "erase", label: "effacer" }]
  m.keyboard.observeField("text", "onTyped")
  if m.keyboard.speaks then
    art(m.top, "mic", [184, 895, 30, 30], t.label2)
    words(m.top, "Ou parle dans le micro de la télécommande.", 25, "Regular", t.label2, 230, 892, 36)
  end if
  ' (the list starts before the first card: room for its ring and its shadow)
  m.shelves = put(m.top, "Shelves", { translation: [790, 114], left: 60, wide: 1130 })
  m.shelves.sizes = { poster: { w: 230, room: 397, space: 32, title: -4, row: 464 }, channel: { w: 320, room: 288, space: 32, title: 8, row: 354 } }
  m.shelves.observeField("chosen", "onChosen")
  m.empty = words(m.top, "", 30, "Medium", t.label2, 850, 480, 42, { w: 930, align: "center", lines: 3 })
  m.right = false
end sub

sub enter(_first as dynamic)
  place()
end sub

sub place()
  if m.right then m.shelves.setFocus(true) else m.keyboard.setFocus(true)
end sub

sub onTyped()
  if m.keyboard.text.trim() = "" then
    never("ask")
    m.asked = invalid
    m.shelves.visible = false
    m.empty.text = ""
  else
    later("ask", 0.4, "search")
  end if
end sub

sub search()
  m.asked = ask("/api/tv/search?q=" + urlPart(m.keyboard.text.trim()), "onFound", { make: "search" })
end sub

sub onFound(event as object)
  answer = event.getRoSGNode()
  if m.asked = invalid or not answer.isSameNode(m.asked) then return
  m.empty.text = ""
  if not answer.ok then m.empty.text = answer.error
  if answer.ok and answer.data.empty <> invalid then m.empty.text = answer.data.empty
  m.shelves.visible = m.empty.text = ""
  if m.shelves.visible then
    m.shelves.rows = answer.rows
    if not m.right then m.shelves.at = [0, 0]
  end if
end sub

sub onChosen()
  openCard(m.shelves.chosen)
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  if key = "right" and not m.right and m.shelves.visible and m.shelves.rows <> invalid then
    m.right = true
    place()
    return true
  else if (key = "left" or key = "back") and m.right then
    m.right = false
    place()
    return true
  end if
  return key = "right"
end function
