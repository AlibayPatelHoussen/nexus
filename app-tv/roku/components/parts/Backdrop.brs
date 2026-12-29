sub init()
  m.on = put(m.top, "Poster", { loadDisplayMode: "scaleToZoom", opacity: 0 })
  m.next = put(m.top, "Poster", { loadDisplayMode: "scaleToZoom", opacity: 0 })
  m.on.observeField("loadStatus", "onLoad")
  m.next.observeField("loadStatus", "onLoad")
end sub

sub place()
  at = m.top.box
  for each poster in [m.on, m.next]
    poster.setFields({ translation: [at[0], at[1]], width: at[2], height: at[3], loadWidth: at[2], loadHeight: at[3] })
  end for
end sub

sub onUri()
  if m.top.uri = m.on.uri then
    glide("fade", 0.3, [[m.on, "opacity", 1.0], [m.next, "opacity", 0.0]])
  else if m.top.uri = "" then
    glide("fade", 0.3, [[m.on, "opacity", 0.0], [m.next, "opacity", 0.0]])
  else if m.next.uri = m.top.uri and m.next.loadStatus = "ready" then
    swap()
  else
    m.next.uri = m.top.uri
  end if
end sub

sub onLoad(event as object)
  if event.getData() = "ready" and m.next.uri = m.top.uri and event.getRoSGNode().isSameNode(m.next) then swap()
end sub

sub swap()
  was = m.on
  m.on = m.next
  m.next = was
  m.top.appendChild(m.on) ' on top
  glide("fade", 0.45, [[m.on, "opacity", 1.0], [m.next, "opacity", 0.0]])
end sub
