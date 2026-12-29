sub enter(first as dynamic)
  if first <> true then return
  if m.top.params.message = "" then
    art(m.top, "logo-180", [870, 450, 180, 180])
    later("slow", 2.5, "onSlow")
    m.top.setFocus(true)
    return
  end if
  m.notice = put(m.top, "Notice", { title: "Nexus ne répond pas", button: "Réessayer", other: "Changer d’adresse", middle: 960 })
  m.notice.observeField("chosen", "onRetry")
  m.notice.message = m.top.params.message
  m.notice.setFocus(true)
end sub

sub leave(_last as dynamic)
  never("slow")
end sub

sub onSlow()
  line = words(m.top, "Connexion à Nexus…", 29, "Regular", ink().label2, 460, 666, 42, { w: 1000, align: "center" })
  line.opacity = 0
  glide("slow", 0.4, [[line, "opacity", 1.0]])
end sub

sub onRetry()
  if m.notice.chosen = "other" then m.top.go = { address: true } else m.top.go = { start: true }
end sub
