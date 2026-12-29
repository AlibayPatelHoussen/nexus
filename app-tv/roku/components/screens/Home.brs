sub init()
  t = ink()
  m.top.menu = "accueil"
  m.top.clock = t.label ' (white once a picture is behind)
  m.heros = []
  m.at = 0
  m.past = 0 ' how many titles the viewer went past: Left goes back as many times, then to the menu
  m.down = false
  m.seen = -1
  m.hero = put(m.top, "Group", { opacity: 0 })
  ' (the words are white: dark behind them until the picture is there, or without one)
  if not t.dark then put(m.hero, "Rectangle", { width: 1920, height: 890, color: "0x1C1C1EFF" })
  m.back = put(m.hero, "Backdrop", { box: [0, 0, 1920, 890] })
  art(m.hero, "fade-home-left", [0, 0, 1920, 1080], "0x0D100EFF")
  if t.dark then
    art(m.hero, "fade-home-bottom", [0, 0, 1920, 1080], t.bg)
  else
    ' The picture stays whole behind the words, which are white, and melts under them
    art(m.hero, "fade-home-bottom", [0, 556, 1920, 300], t.bg)
    put(m.hero, "Rectangle", { translation: [0, 850], width: 1920, height: 230, color: t.bg })
  end if
  m.text = put(m.hero, "Group")
  m.lead = words(m.text, "À la une", 25, "SemiBold", "0xFFFFFFD6", 184, 0, 30)
  m.logo = put(m.text, "Poster", { width: 840, height: 214 })
  m.title = words(m.text, "", 76, "Bold", "0xFFFFFFFF", 181, 0, 84, { w: 860, lines: 2 })
  m.facts = put(m.text, "Facts", { colour: "0xFFFFFFE6" })
  m.over = words(m.text, "", 28, "Regular", "0xFFFFFFEB", 184, 0, 39, { w: 820, lines: 3 })
  m.dots = put(m.hero, "Group")
  m.buttons = put(m.hero, "Buttons", { translation: [187, 634], gap: 24 })
  m.buttons.observeField("chosen", "onButton")
  m.shelves = put(m.top, "Shelves", { translation: [0, 762] })
  m.shelves.observeField("chosen", "onChosen")
  m.edge = art(m.top, "fade-rail", [0, 0, 164, 1080], t.bg)
  m.edge.opacity = 0
  m.waiting = put(m.top, "Waiting", { rows: [[820, "wide"]], on: true })
  m.notice = put(m.top, "Notice", { visible: false })
  m.notice.observeField("chosen", "load")
end sub

sub enter(first as dynamic)
  if first = true or m.seen <> m.global.stale then load()
  place()
  m.here = true
  turnLater()
end sub

sub leave(_last as dynamic)
  m.here = false
  never("turn")
end sub

sub place()
  if m.notice.visible then
    m.notice.setFocus(true)
  else if m.down then
    m.shelves.setFocus(true)
  else
    m.buttons.setFocus(true)
  end if
end sub

sub load()
  m.seen = m.global.stale
  m.asked = ask("/api/tv/page/" + m.top.params.page, "onPage", { make: "page" })
end sub

sub onPage(event as object)
  answer = event.getRoSGNode()
  if not answer.isSameNode(m.asked) then return
  m.waiting.on = false
  empty = invalid
  if not answer.ok then
    if m.shelves.rows <> invalid then return ' (what is shown stays)
    empty = { title: "Impossible d’ouvrir la page", message: answer.error, button: "Réessayer" }
  else if answer.data.empty <> invalid then
    empty = answer.data.empty
    empty.button = ""
  end if
  mine = m.top.isInFocusChain()
  m.notice.visible = empty <> invalid
  m.hero.visible = empty = invalid
  m.shelves.visible = empty = invalid
  if empty <> invalid then
    m.notice.setFields({ title: empty.title, button: empty.button, message: empty.message })
  else
    ' The billboard stays the one shown: only the shelves move when a title was watched
    if m.heros.count() = 0 then
      m.heros = answer.data.hero
      m.down = m.heros.count() = 0
      if not m.down then showHero()
    end if
    m.shelves.rows = answer.rows
    slide(0)
  end if
  if mine then place()
end sub

' ── À la une ────────────────────────────────────────────

sub showHero()
  card = m.heros[m.at]
  hasLogo = some(card.logo) <> ""
  m.logo.uri = some(card.logo)
  m.logo.visible = hasLogo
  m.title.visible = not hasLogo
  m.over.text = card.overview
  m.facts.setFields({ text: card.facts, rating: some(card.rating) })
  ' From the bottom: the words stand on the buttons
  y = 602
  if card.overview <> "" then
    y = y - m.over.localBoundingRect().height
    m.over.translation = [184, y]
    y = y - 20
  end if
  y = y - 36
  m.facts.translation = [184, y]
  y = y - 20
  if hasLogo then
    y = y - 214
    m.logo.translation = [176, y]
    y = y - 14
  else
    m.title.text = card.title
    y = y - m.title.localBoundingRect().height
    m.title.translation = [181, y]
    y = y - 20
  end if
  m.lead.translation = [184, y - 30]
  m.back.uri = card.back
  heart = "plus"
  if card.favorite = true then heart = "check"
  m.buttons.items = [{ id: "play", label: "Lecture", icon: "play", pad: 44 }, { id: "mine", icon: heart, round: true }, { id: "more", icon: "info", round: true }]
  dots()
  if m.hero.opacity = 0 then glide("hero", 0.35, [[m.hero, "opacity", 1.0]])
  glide("words", 0.3, [[m.text, "opacity", 1.0]])
end sub

sub dots()
  m.dots.removeChildrenIndex(m.dots.getChildCount(), 0)
  if m.heros.count() < 2 then return
  x = 1840 - (m.heros.count() - 1) * 23 - 34
  for i = 0 to m.heros.count() - 1
    if i = m.at then
      shape(m.dots, 6, [x, 667, 34, 11], "0xFFFFFFFF")
      x = x + 46
    else
      shape(m.dots, 6, [x, 667, 11, 11], "0xFFFFFF73")
      x = x + 23
    end if
  end for
end sub

sub turn(way = 1 as dynamic)
  if m.heros.count() < 2 then return
  if type(way) = "roSGNodeEvent" then
    way = 1
    m.past = 0
  else
    m.past = m.past + way
  end if
  m.at = (m.at + way + m.heros.count()) mod m.heros.count()
  glide("words", 0.16, [[m.text, "opacity", 0.0]], "onFaded")
  turnLater()
end sub

sub onFaded(event as object)
  if event.getData() = "stopped" and m.text.opacity < 0.05 then showHero()
end sub

' Another title after a while, as long as nobody touches anything
sub turnLater()
  if m.here = true and not m.down then later("turn", 12, "turn") else never("turn")
end sub

sub onButton()
  card = m.heros[m.at]
  if m.buttons.chosen = "play" then
    m.top.go = { open: "Player", params: { id: card.id, card: card } }
  else if m.buttons.chosen = "more" then
    m.top.go = { open: "Title", params: { id: card.id, card: card } }
  else
    card.favorite = not (card.favorite = true)
    m.heros[m.at] = card
    keep(card)
    showHero()
    load()
  end if
end sub

' ── Shelves ─────────────────────────────────────────────

sub onChosen()
  openCard(m.shelves.chosen)
end sub

sub slide(seconds as float)
  if m.down then
    moves = [[m.hero, "opacity", 0.0], [m.hero, "translation", [0, -420]], [m.shelves, "translation", [0, 118]], [m.edge, "opacity", 1.0]]
    m.top.clock = ink().label
  else
    moves = [[m.hero, "opacity", 1.0], [m.hero, "translation", [0, 0]], [m.shelves, "translation", [0, 762]], [m.edge, "opacity", 0.0]]
    m.top.clock = "0xFFFFFFFF"
  end if
  if seconds = 0 then
    for each move in moves
      if move[0].isSameNode(m.hero) and move[1] = "opacity" and not m.down then
        ' (it fades in with its picture)
      else
        move[0][move[1]] = move[2]
      end if
    end for
  else
    glide("slide", seconds, moves)
  end if
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or m.notice.visible then return false
  turnLater()
  if key = "down" and not m.down and m.shelves.rows <> invalid then
    m.down = true
    slide(0.32)
    m.shelves.setFocus(true)
    never("turn")
    return true
  else if key = "up" and m.down and m.heros.count() > 0 then
    m.down = false
    slide(0.32)
    m.buttons.setFocus(true)
    turnLater()
    return true
  else if key = "right" and not m.down then
    turn(1)
    return true
  else if key = "left" and not m.down and m.past > 0 then
    turn(-1)
    return true
  end if
  return false
end function
