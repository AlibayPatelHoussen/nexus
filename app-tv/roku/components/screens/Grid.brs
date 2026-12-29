sub init()
  t = ink()
  m.top.menu = "grid"
  m.top.clock = t.label
  m.title = words(m.top, "", 60, "Bold", t.label, 182, 48, 72)
  m.sub = words(m.top, "", 29, "Medium", t.label2, 184, 62, 58)
  m.name = words(m.top, "", 30, "SemiBold", t.label, 184, 132, 38)
  m.facts = put(m.top, "Facts", { colour: t.label2 })
  m.wall = put(m.top, "Wall", { translation: [184, 176] })
  m.wall.observeField("focused", "onFocused")
  m.wall.observeField("chosen", "onChosen")
  m.waiting = put(m.top, "Waiting", { rows: [[202, "poster"], [644, "poster"]], on: true })
  m.notice = put(m.top, "Notice", { visible: false })
  m.notice.observeField("chosen", "load")
  m.next = 1
end sub

sub enter(first as dynamic)
  if first = true then load()
  if m.notice.visible then m.notice.setFocus(true) else m.wall.setFocus(true)
end sub

sub load()
  if m.next = invalid or m.asked <> invalid then return
  m.asked = ask("/api/tv/list?" + m.top.params.more + "&page=" + m.next.toStr(), "onList", { make: "list" })
end sub

sub onList(event as object)
  answer = event.getRoSGNode()
  m.asked = invalid
  m.waiting.on = false
  mine = m.top.isInFocusChain()
  if not answer.ok then
    if m.wall.cards <> invalid then return ' (asked again with the next move)
    m.notice.visible = true
    m.notice.setFields({ title: "Impossible d’ouvrir la liste", button: "Réessayer", message: answer.error })
    if mine then m.notice.setFocus(true)
    return
  end if
  said = answer.data
  m.next = said.next
  if m.wall.cards <> invalid then
    m.wall.cards.appendChildren(answer.rows.getChildren(-1, 0))
    m.wall.grown = true
    return
  end if
  m.notice.visible = false
  m.title.text = said.title
  m.sub.text = some(said.sub)
  m.sub.translation = [184 + widthOf(m.title) + 22, m.sub.translation[1]]
  if answer.rows.getChildCount() = 0 then
    m.notice.visible = true
    m.notice.setFields({ title: "Rien ici pour l’instant", button: "", message: "" })
    return
  end if
  ' Of a style: columns, the card's width, its room (Card.brs), the spaces
  how = { n: 6, w: 250, room: 427, x: 30, y: 15 }
  if said.style = "video" then how = { n: 4, w: 380, room: 359, x: 40, y: 10 }
  if said.style = "channel" then how = { n: 5, w: 320, room: 288, x: 24, y: 10 }
  m.names = said.style = "poster"
  if not m.names then m.wall.translation = [184, 142]
  m.wall.how = how
  m.wall.cards = answer.rows
  if mine then m.wall.setFocus(true)
end sub

sub onFocused()
  at = m.wall.focused
  child = m.wall.cards.getChild(at)
  if child <> invalid and m.names then
    m.name.text = child.card.title
    m.facts.setFields({ text: some(child.card.facts), rating: some(child.card.rating), translation: [184 + widthOf(m.name) + 20, 133] })
  end if
  if at >= m.wall.cards.getChildCount() - 4 * m.wall.how.n then load()
end sub

sub onChosen()
  child = m.wall.cards.getChild(m.wall.chosen)
  if child <> invalid then openCard({ card: child.card, shelf: { id: m.top.params.more.replace("of=iptv&", "") } })
end sub
