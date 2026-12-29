sub init()
  t = ink()
  m.top.menu = "browse"
  m.top.clock = "0xFFFFFFFF"
  if not t.dark then m.top.clock = t.label
  m.back = put(m.top, "Backdrop", { box: [420, 0, 1500, 844] })
  art(m.top, "fade-page-left", [420, 0, 1500, 846], t.bg)
  art(m.top, "fade-page-bottom", [0, 200, 1920, 646], t.bg)
  m.head = put(m.top, "Group", { translation: [184, 132] })
  m.title = words(m.head, "", 76, "Bold", t.label, -3, 0, 84)
  m.long = words(m.head, "", 56, "Bold", t.label, -2, 0, 64, { w: 860, lines: 2 })
  m.facts = put(m.head, "Facts", { colour: t.label })
  m.over = words(m.head, "", 28, "Regular", t.label, 0, 0, 39, { w: 800, lines: 3 })
  m.shelves = put(m.top, "Shelves", { translation: [0, 506] })
  m.shelves.observeField("focused", "onFocused")
  m.shelves.observeField("chosen", "onChosen")
  art(m.top, "fade-rail", [0, 520, 164, 560], t.bg)
  m.notice = put(m.top, "Notice", { visible: false })
  m.notice.observeField("chosen", "load")
  m.seen = -1
end sub

sub enter(first as dynamic)
  if first = true or m.seen <> m.global.stale then load()
  place()
end sub

sub place()
  if m.notice.visible then m.notice.setFocus(true) else m.shelves.setFocus(true)
end sub

sub load()
  m.seen = m.global.stale
  m.asked = ask("/api/tv/page/" + m.top.params.page, "onPage", { make: "page" })
end sub

sub onPage(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  empty = invalid
  if not answer.ok then
    ' (what is shown stays)
    if m.shelves.rows <> invalid then return
    empty = { title: "Impossible d’ouvrir la page", message: answer.error, button: "Réessayer" }
  else if answer.data.empty <> invalid then
    empty = answer.data.empty
    empty.button = ""
  end if
  had = m.notice.visible
  m.notice.visible = empty <> invalid
  m.shelves.visible = empty = invalid
  m.head.visible = empty = invalid
  if empty <> invalid then
    m.notice.setFields({ title: empty.title, button: empty.button, message: empty.message })
  else
    m.shelves.rows = answer.rows
  end if
  if m.top.isInFocusChain() or had then place()
end sub

sub onFocused()
  m.next = m.shelves.focused
  if m.shown = invalid then show() else later("show", 0.22, "show")
end sub

' The title under the focus, above the shelves
sub show()
  card = m.next.card
  if card.act = "list" then return
  m.shown = card
  m.title.text = card.title
  m.title.visible = true
  long = widthOf(m.title) > 800
  if long then m.long.text = card.title
  m.title.visible = not long
  m.long.visible = long
  y = 104
  if long then y = m.long.localBoundingRect().height + 26
  facts = some(card.facts)
  if facts = "" then facts = some(card.sub)
  m.facts.setFields({ text: facts, rating: some(card.rating), translation: [0, y] })
  if facts <> "" then y = y + 56
  m.over.text = some(card.overview)
  m.over.translation = [0, y + 2.6]
  m.back.uri = some(card.back)
end sub

sub onChosen()
  openCard(m.shelves.chosen)
end sub
