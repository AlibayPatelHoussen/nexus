' What a card opens (pages, search, lists)

sub openCard(found as object)
  card = found.card
  if card.act = "list" then
    m.top.go = { open: "Grid", params: { more: card.more } }
  else if card.act = "channel" then
    from = invalid
    if found.shelf <> invalid then from = found.shelf.id
    m.top.go = { open: "Live", params: { id: card.id, card: card, from: from } }
  else if card.act = "play" then
    m.top.go = { open: "Player", params: { id: card.id, episodeId: card.episodeId, card: card } }
  else
    m.top.go = { open: "Title", params: { id: card.id, card: card } }
  end if
end sub

function some(value as dynamic) as string
  if value = invalid then return ""
  return value
end function

' « Ma liste »: the change is told to Nexus, the pages kept underneath are read again when they come back
sub keep(card as object)
  tell("/api/tv/favorite", { id: card.id, on: card.favorite, channel: card.act = "channel" })
  m.global.stale = m.global.stale + 1
  m.seen = m.global.stale
end sub
