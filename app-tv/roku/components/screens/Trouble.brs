sub init()
  m.notice = put(m.top, "Notice", { title: "Nexus ne répond pas", button: "Réessayer", middle: 960 })
  m.notice.observeField("chosen", "onRetry")
end sub

sub enter(first as dynamic)
  ' (opened with no message while Nexus is asked again)
  m.notice.visible = m.top.params.message <> ""
  if first = true then m.notice.message = m.top.params.message
  m.notice.setFocus(true)
end sub

sub onRetry()
  m.top.go = { start: true }
end sub
