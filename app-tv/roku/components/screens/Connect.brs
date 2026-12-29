sub init()
  put(m.top, "Poster", { uri: "pkg:/images/connect.webp", loadSync: true, width: 1920, height: 1080 })
  white = "0xF5F5F7FF"
  grey = "0xB4B4BAFF"
  art(m.top, "logo-80", [160, 112, 80, 80])
  words(m.top, "Nexus", 48, "Bold", white, 264, 112, 80)
  words(m.top, "Connecte cette télévision", 68, "Bold", white, 157, 288, 78)
  words(m.top, "Scanne le code avec ton téléphone, ou ouvre Nexus et va dans", 31, "Regular", "0xD6D6DBFF", 160, 392, 44)
  where = words(m.top, "Réglages › Télévision", 31, "SemiBold", "0xFFFFFFFF", 160, 436, 44)
  words(m.top, ", puis saisis :", 31, "Regular", "0xD6D6DBFF", 160 + widthOf(where), 436, 44)
  m.code = put(m.top, "Group", { translation: [160, 524] })
  words(m.top, "Rien à taper sur la télécommande : ton mot de passe reste sur ton téléphone." + chr(10) + "Le code change toutes les 10 minutes.", 26, "Regular", grey, 160, 706, 38, { w: 900, lines: 2 })
  m.qr = put(m.top, "Poster", { translation: [1290, 300], width: 420, height: 420 })
  m.host = words(m.top, hostOf(m.global.address), 26, "Regular", grey, 160, 944, 72)
  m.buttons = put(m.top, "Buttons", {})
  m.buttons.items = [{ id: "address", label: "Changer d’adresse", pad: 34 }]
  m.buttons.translation = [160 + widthOf(m.host) + 44, 944]
  m.buttons.observeField("chosen", "onAddress")
  m.trouble = words(m.top, "", 29, "Medium", "0xFF6961FF", 160, 560, 42, { w: 900, lines: 2 })
end sub

function hostOf(address as string) as string
  parts = address.split("/")
  if parts.count() > 2 then return parts[2]
  return address
end function

sub enter(_first as dynamic)
  m.buttons.setFocus(true)
  newCode()
end sub

sub leave(_last as dynamic)
  never("poll")
  never("again")
end sub

sub newCode()
  television = televisionInfo()
  television.address = m.global.address
  ask("/api/auth/tv/code", "onCode", { method: "POST", make: "code", body: television })
end sub

sub onCode(event as object)
  answer = event.getRoSGNode()
  if not answer.ok then
    m.trouble.text = answer.error
    m.code.visible = false
    later("again", 5, "newCode")
    return
  end if
  m.trouble.text = ""
  m.code.visible = true
  said = answer.data
  m.secret = said.deviceCode
  m.qr.uri = said.qr
  tiles(said.code)
  if said.page <> invalid then m.host.text = hostOf(said.page)
  m.buttons.translation = [160 + widthOf(m.host) + 44, 944]
  later("poll", said.interval, "poll")
end sub

sub tiles(code as string)
  m.code.removeChildrenIndex(m.code.getChildCount(), 0)
  x = 0
  for i = 0 to code.len() - 1
    if i = 3 then
      shape(m.code, 3, [x, 66, 22, 6], "0xFFFFFF66")
      x = x + 38
    end if
    art(m.code, "tile.9", [x, 0, 108, 138])
    words(m.code, code.mid(i, 1), 78, "Bold", "0xFFFFFFFF", x, 0, 138, { w: 108, align: "center" })
    x = x + 124
  end for
end sub

sub poll()
  ask("/api/auth/tv/poll", "onPoll", { method: "POST", make: "poll", body: { deviceCode: m.secret } })
end sub

sub onPoll(event as object)
  answer = event.getRoSGNode()
  state = answer.data.status
  if answer.ok and state = "ok" then
    m.top.go = { start: true, say: "Connecté" }
  else if answer.ok and state = "waiting" then
    later("poll", 3, "poll")
  else if answer.ok then
    if state = "refused" then m.top.go = { say: "Connexion refusée sur le téléphone" }
    newCode()
  else
    later("poll", 5, "poll")
  end if
end sub

sub onAddress()
  m.top.go = { address: true }
end sub
