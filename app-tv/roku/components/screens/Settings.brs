sub init()
  t = ink()
  m.top.menu = "reglages"
  m.top.clock = t.label
  words(m.top, "Réglages", 60, "Bold", t.label, 182, 84, 72)
  words(m.top, "Apparence", 32, "Bold", t.label, 184, 214, 40)
  m.cards = []
  look = m.global.look
  if look = "" then look = "auto"
  ids = ["auto", "clair", "sombre"]
  names = ["Auto", "Clair", "Sombre"]
  for i = 0 to 2
    id = ids[i]
    c = { id: id, box: put(m.top, "Group", { translation: [184 + i * 484, 276], scaleRotateCenter: [220, 124] }) }
    c.behind = put(c.box, "Group", { opacity: 0 })
    lift = art(c.behind, "lift-440", [-90, -56, 620, 428])
    lift.opacity = t.lift
    art(c.behind, "ring-28.9", [-5, -5, 450, 258], t.ring)
    art(c.box, "look-" + id, [0, 0, 440, 248])
    c.under = put(m.top, "Group", { translation: [184 + i * 484, 548] })
    label = words(c.under, names[i], 28, "SemiBold", t.label, 46, 0, 36)
    c.x = 184 + i * 484 + (440 - 46 - widthOf(label)) / 2
    c.under.translation = [c.x, 544]
    if id = look then
      art(c.under, "radio-on", [0, 2, 32, 32])
      m.at = i
    else
      art(c.under, "radio-off", [0, 2, 32, 32], t.label2)
    end if
    m.cards.push(c)
  end for
  words(m.top, "Auto : clair le jour, sombre le soir. Ce choix est propre à cette télévision.", 25, "Regular", t.label2, 184, 620, 36)
  words(m.top, "Compte", 32, "Bold", t.label, 184, 716, 40)
  shape(m.top, 32, [184, 776, 1408, 132], t.surface)
  user = m.global.user
  shape(m.top, 38, [218, 804, 76, 76], "0x5856D6FF")
  words(m.top, user.initial, 36, "SemiBold", "0xFFFFFFFF", 218, 804, 76, { w: 76, align: "center" })
  words(m.top, user.name, 30, "SemiBold", t.label, 320, 806, 38, { w: 800 })
  words(m.top, hostName(), 25, "Regular", t.label2, 320, 844, 34, { w: 800 })
  m.out = put(m.top, "Buttons", { over: false })
  m.out.items = [{ id: "out", label: "Se déconnecter", icon: "logout", pad: 34, tone: "red" }]
  m.out.translation = [1562 - m.out.wide, 806]
  m.out.observeField("chosen", "onOut")
  version = words(m.top, "Nexus pour la télévision · version " + appVersion(), 25, "Regular", t.label2, 184, 938, 36)
  m.update = invalid
  if m.global.update then
    version.text = version.text + " · une nouvelle est prête"
    m.update = put(m.top, "Buttons", { over: false, translation: [184 + widthOf(version) + 36, 920] })
    m.update.items = [{ id: "update", label: "Mettre à jour", pad: 34 }]
    m.update.observeField("chosen", "onUpdate")
  end if
  m.zone = "cards"
end sub

function hostName() as string
  parts = m.global.address.split("/")
  if parts.count() > 2 then return parts[2]
  return m.global.address
end function

sub enter(_first as dynamic)
  if m.zone = "out" then
    m.out.setFocus(true)
  else if m.zone = "update" then
    m.update.setFocus(true)
  else
    m.top.setFocus(true)
  end if
  light()
end sub

sub leave(_last as dynamic)
  light()
end sub

sub light()
  moves = []
  for i = 0 to 2
    c = m.cards[i]
    lit = m.zone = "cards" and i = m.at and m.top.isInFocusChain()
    grow = 1.0
    behind = 0.0
    y = 544
    if lit then
      grow = 1.07
      behind = 1.0
      y = 552
    end if
    moves.append([[c.box, "scale", [grow, grow]], [c.behind, "opacity", behind], [c.under, "translation", [c.x, y]]])
  end for
  glide("light", 0.16, moves)
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  if m.zone = "cards" then
    if key = "right" and m.at < 2 then
      m.at = m.at + 1
    else if key = "left" and m.at > 0 then
      m.at = m.at - 1
    else if key = "down" then
      m.zone = "out"
      m.out.setFocus(true)
    else if key = "OK" then
      look = m.cards[m.at].id
      if look = "auto" then look = ""
      if look <> m.global.look then m.top.go = { look: look }
      return true
    else
      if key = "left" then later("light", 0.05, "light") ' the menu opens
      return key = "right"
    end if
    light()
    return true
  else if key = "up" and m.zone = "update" then
    m.zone = "out"
    m.out.setFocus(true)
    return true
  else if key = "up" then
    m.zone = "cards"
    m.top.setFocus(true)
    light()
    return true
  else if key = "down" and m.zone = "out" and m.update <> invalid then
    m.zone = "update"
    m.update.setFocus(true)
    return true
  end if
  return key = "down" or key = "right"
end function

' Nexus puts the new version on this television, whose app closes and opens again
sub onUpdate()
  if m.updating = true then return
  m.updating = true
  m.update.items = [{ id: "update", label: "Installation…", pad: 34 }]
  ask("/api/tv/app/update", "onUpdated", { method: "POST", body: { ip: CreateObject("roDeviceInfo").getConnectionInfo().ip }, timeout: 120 })
end sub

sub onUpdated(event as object)
  answer = event.getRoSGNode()
  if answer.ok then return
  m.updating = false
  m.update.items = [{ id: "update", label: "Mettre à jour", pad: 34 }]
  if m.zone = "update" then m.update.setFocus(true)
  m.top.go = { say: answer.error }
end sub

sub onOut()
  ask("/api/auth/logout", "onGone", { method: "POST", body: { refreshToken: "me" }, timeout: 8 })
end sub

' Whatever Nexus says, this television forgets the session
sub onGone(_event as object)
  m.global.api.save = { refresh: "" }
  m.top.go = { connect: true }
end sub
