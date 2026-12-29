sub init()
  t = ink()
  words(m.top, "Où est Nexus ?", 60, "Bold", t.label, 158, 56, 72)
  m.keyboard = put(m.top, "Keyboard", { translation: [160, 156], icon: "wifi", hint: "nexus.exemple.fr" })
  m.keyboard.keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "-", ":", "/", ".fr", ".com"]
  m.keyboard.low = [{ id: "erase", label: "effacer" }, { id: "go", label: "continuer" }]
  m.keyboard.observeField("chosen", "onTyped")
  words(m.top, "Sur ton réseau", 32, "Bold", t.label, 850, 176, 40)
  m.state = words(m.top, "Recherche de Nexus…", 27, "Regular", t.label2, 850, 236, 38, { w: 900, lines: 2 })
  m.found = put(m.top, "Buttons", { translation: [850, 236], over: false, items: [] })
  m.found.observeField("chosen", "onFound")
  words(m.top, "Ou écris son adresse", 32, "Bold", t.label, 850, 396, 40)
  words(m.top, "Celle que tu ouvres sur ton téléphone ou ton ordinateur, par exemple nexus.exemple.fr. Si ta télévision est chez toi, l’adresse du serveur marche aussi, par exemple 192.168.1.20.", 27, "Regular", t.label2, 850, 456, 38, { w: 860, lines: 5 })
  m.trouble = words(m.top, "", 27, "Medium", t.red, 850, 680, 38, { w: 860, lines: 3 })
  m.hosts = []
end sub

sub enter(_first as dynamic)
  m.keyboard.setFocus(true)
  if m.global.address <> "" then m.keyboard.text = m.global.address.replace("https://", "").replace("http://", "")
  m.finder = CreateObject("roSGNode", "Finder")
  m.finder.observeField("found", "onHost")
  m.finder.observeField("over", "onOver")
  m.finder.control = "RUN"
end sub

sub leave(_last as dynamic)
  m.finder.control = "STOP"
end sub

sub onHost(event as object)
  m.hosts.push(event.getData())
  items = []
  for each host in m.hosts
    items.push({ id: host, label: "Nexus · " + host.replace("http://", "").replace(":3001", ""), pad: 34 })
  end for
  m.found.items = items
  m.state.visible = false
  if m.hosts.count() = 1 and m.keyboard.text = "" then m.found.setFocus(true)
end sub

sub onOver()
  if m.hosts.count() = 0 then m.state.text = "Pas trouvé : le serveur n’est pas sur le même réseau que la télévision, ou il est éteint."
end sub

sub onFound()
  attempt([m.found.chosen])
end sub

sub onTyped()
  text = m.keyboard.text.trim()
  while text.right(1) = "/"
    text = text.left(text.len() - 1)
  end while
  if text = "" then return
  if text.left(4) = "http" then
    attempt([text])
  else if CreateObject("roRegex", "^[0-9.]+$", "").isMatch(text) then
    attempt(["http://" + text + ":3001", "http://" + text])
  else if text.inStr(":") > 0 then
    attempt(["http://" + text, "https://" + text])
  else
    attempt(["https://" + text, "http://" + text, "http://" + text + ":3001"])
  end if
end sub

' One address after the other, until Nexus answers
sub attempt(hosts as object)
  m.left = hosts
  m.trouble.color = ink().label2
  m.trouble.text = "Connexion à Nexus…"
  attemptNext()
end sub

sub attemptNext()
  host = m.left.shift()
  if host = invalid then
    m.trouble.color = ink().red
    m.trouble.text = "Nexus ne répond pas à cette adresse. Vérifie-la, et que le serveur est allumé."
    return
  end if
  ask("/api/health", "onHealth", { host: host, timeout: 8 })
end sub

sub onHealth(event as object)
  answer = event.getRoSGNode()
  if answer.ok and answer.data.status = "ok" and answer.data.startedAt <> invalid then
    m.global.api.save = { address: answer.host, addresses: "" }
    m.global.address = answer.host
    m.top.go = { start: true } ' (the code, when nobody is signed in there)
  else
    attemptNext()
  end if
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press then return false
  if key = "right" and m.keyboard.isInFocusChain() and m.hosts.count() > 0 then
    m.found.setFocus(true)
    return true
  else if key = "left" and m.found.isInFocusChain() then
    m.keyboard.setFocus(true)
    return true
  else if key = "back" and m.global.address <> "" then
    m.top.go = { start: true }
    return true
  end if
  return false
end function
