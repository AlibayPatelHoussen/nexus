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
  words(m.top, "Rien à taper sur la télécommande : ton mot de passe reste sur ton téléphone.", 26, "Regular", grey, 160, 706, 38)
  words(m.top, "Le code change toutes les 10 minutes.", 26, "Regular", grey, 160, 744, 38)
  m.qr = put(m.top, "Poster", { translation: [1290, 300], width: 420, height: 420 })
  m.host = words(m.top, hostOf(m.global.address), 26, "Regular", grey, 160, 944, 72)
  m.buttons = put(m.top, "Buttons", {})
  m.buttons.items = [{ id: "address", label: "Changer d’adresse", pad: 34 }]
  m.buttons.translation = [160 + widthOf(m.host) + 44, 944]
  m.buttons.observeField("chosen", "onAddress")
  m.trouble = words(m.top, "", 29, "Medium", "0xFF6961FF", 160, 560, 42, { w: 900, lines: 2 })
  m.detail = words(m.top, "", 20, "Regular", "0x98989DFF", 160, 872, 28)
  m.age = CreateObject("roTimespan") ' of the code shown
  m.here = false
  m.asking = false
  m.lost = 0 ' codes that came to nothing since this page is open
  m.silent = 0 ' questions without an answer, one after the other
end sub

function hostOf(address as string) as string
  parts = address.split("/")
  if parts.count() > 2 then return parts[2]
  return address
end function

sub enter(_first as dynamic)
  m.here = true
  m.buttons.setFocus(true)
  newCode()
end sub

sub leave(_last as dynamic)
  m.here = false
  never("poll")
  never("again")
end sub

sub newCode()
  if not m.here or m.asking then return
  m.asking = true
  television = televisionInfo()
  television.address = m.global.address
  ask("/api/auth/tv/code", "onCode", { method: "POST", make: "code", body: television })
end sub

sub onCode(event as object)
  answer = event.getRoSGNode()
  m.asking = false
  if not m.here then return
  if not answer.ok then
    another(answer.error, answer)
    return
  end if
  said = answer.data
  m.lasts = 600
  if said.expiresIn <> invalid then m.lasts = said.expiresIn
  m.age.mark()
  m.silent = 0
  m.qr.uri = said.qr
  tiles(said.code)
  if said.page <> invalid then m.host.text = hostOf(said.page)
  m.buttons.translation = [160 + widthOf(m.host) + 44, 944]
  show("")
  later("poll", said.interval, "poll")
end sub

' The code and its QR code or, in their place, why there is none that works
sub show(trouble as string)
  m.trouble.text = trouble
  m.code.visible = trouble = ""
  m.qr.visible = trouble = ""
end sub

' Another code, later and later: asked in a loop, Nexus would end up refusing them all
sub another(why as string, answer as object)
  m.lost = m.lost + 1
  show(why)
  explain(answer)
  later("again", clamp(10 * m.lost - 5, 5, 60), "newCode")
end sub

' In small, from the first trouble on: a photo of the screen then says what happened
sub explain(answer as object)
  os = CreateObject("roDeviceInfo").getOSVersion()
  said = answer.path.mid(13) + " " + answer.status.toStr() ' « code 429 », « poll 200 »
  for each more in [answer.code, answer.data.status, answer.data.why]
    if more <> invalid and more <> "" then said = said + " " + more
  end for
  app = "App " + appVersion()
  if builtIn().build <> invalid then app = app + " " + builtIn().build
  m.detail.text = app + "  ·  Roku OS " + os.major + "." + os.minor + "." + os.revision + "  ·  " + m.global.address + "  ·  " + said + "  ·  " + m.lost.toStr()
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
  ask("/api/auth/tv/poll", "onPoll", { method: "POST", make: "poll" }) ' (its secret is written by components/Api)
end sub

sub onPoll(event as object)
  answer = event.getRoSGNode()
  state = answer.data.status
  if not answer.ok then state = ""
  if state = "ok" then
    m.top.go = { start: true, say: "Connecté" }
  else if not m.here then
    return
  else if state = "waiting" then
    if m.silent > 2 then show("")
    m.silent = 0
    later("poll", 3, "poll")
  else if state = "refused" then
    m.top.go = { say: "Connexion refusée sur le téléphone" }
    newCode()
  else if state = "expired" and m.age.totalSeconds() >= m.lasts - 10 then
    newCode()
  else if state = "expired" then
    another("Ce code ne sert plus : un nouveau arrive dans un instant.", answer)
  else
    ' No answer: the code is still good when Nexus gives one again
    m.silent = m.silent + 1
    if m.silent = 3 then
      show(answer.error)
      explain(answer)
    end if
    later("poll", 5, "poll")
  end if
end sub

sub onAddress()
  m.top.go = { address: true }
end sub
