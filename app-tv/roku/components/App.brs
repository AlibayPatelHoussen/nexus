sub init()
  m.top.backgroundUri = ""
  ' (https: every picture and video of the app)
  agent = CreateObject("roHttpAgent")
  agent.setCertificatesFile("common:/certs/ca-bundle.crt")
  m.top.setHttpAgent(agent)
  m.stack = []
  m.look = ""
  m.global.addFields({ theme: themeOf(true), address: "", user: { name: "", initial: "" }, searched: "", look: "", stale: 0, update: false })
  m.global.addField("api", "node", false)
  m.screens = put(m.top, "Group")
  m.rail = put(m.top, "Rail", { visible: false })
  m.rail.observeField("chosen", "onMenu")
  m.clock = words(m.top, "", 30, "Medium", "0xFFFFFFFF", 1540, 47, 48, { w: 300, align: "right" })
  m.toast = put(m.top, "Group", { opacity: 0 })
  dress("")
  m.top.setFocus(true)

  m.api = CreateObject("roSGNode", "Api")
  m.api.observeField("ready", "onReady")
  m.api.observeField("signedOut", "onSignedOut")
  m.api.observeField("address", "onAddress")
  m.global.api = m.api
  m.api.control = "RUN"
  tick()
  later("clock", 10, "tick", true)
end sub

' ── Opening ─────────────────────────────────────────────

sub onReady()
  saved = m.api.saved
  dress(saved.look)
  m.global.address = saved.address
  if saved.address = "" then
    root("Address", {})
  else if saved.refresh then
    root("Opening", { message: "" })
    start()
  else
    root("Connect", {})
  end if
end sub

sub onAddress()
  m.global.address = m.api.address
end sub

sub start()
  ask("/api/tv/start", "onStart", { method: "POST", body: { app: appVersion(), build: builtIn().build, caps: televisionCaps() } })
end sub

sub onStart(event as object)
  answer = event.getRoSGNode()
  if answer.status = 401 or answer.status = 403 then
    onSignedOut()
  else if not answer.ok then
    why = answer.error
    if answer.status <= 0 then why = "Vérifie que le serveur est allumé et que cette télévision est bien connectée."
    root("Opening", { message: why })
  else
    m.global.user = answer.data.user
    if answer.data.search <> invalid then m.global.searched = answer.data.search
    m.rail.setFields({ user: answer.data.user, items: answer.data.menu })
    m.global.update = answer.data.update = true
    openPage(answer.data.home)
    if m.global.update then say("Nouvelle version de l’app : Réglages › Mettre à jour")
  end if
end sub

sub onSignedOut()
  m.global.user = { name: "", initial: "" }
  root("Connect", {})
end sub

' ── Appearance ──────────────────────────────────────────

sub dress(look as string)
  m.look = look
  theme = themeOf(isDark(look))
  m.global.setFields({ look: look, theme: theme })
  m.ink = theme
  m.top.backgroundColor = theme.bg
end sub

' ── Screens ─────────────────────────────────────────────

sub openPage(id as string)
  m.rail.current = id
  if id = "accueil" then
    root("Home", { page: id })
  else if id = "iptv" then
    root("Iptv", { page: id })
  else if id = "recherche" then
    root("Search", { page: id })
  else if id = "reglages" then
    root("Settings", { page: id })
  else
    root("Browse", { page: id })
  end if
end sub

sub root(name as string, params as object)
  while m.stack.count() > 0
    drop()
  end while
  add(name, params)
end sub

sub add(name as string, params as object)
  if m.stack.count() > 0 then
    under = m.stack.peek()
    under.callFunc("leave", false)
    under.visible = false
  end if
  ' Over a video everything is dark, whatever the appearance
  if name = "Player" or name = "Live" then m.global.theme = themeOf(true)
  screen = CreateObject("roSGNode", name)
  screen.focusable = true ' (else it cannot take the focus back from a piece of its own)
  screen.observeField("go", "onGo")
  screen.observeField("clock", "onDress")
  screen.observeField("menu", "onDress")
  m.screens.appendChild(screen)
  screen.params = params
  m.stack.push(screen)
  onDress()
  screen.callFunc("enter", true)
end sub

sub drop()
  screen = m.stack.pop()
  screen.unobserveField("go")
  screen.callFunc("leave", true)
  m.screens.removeChild(screen)
  m.global.theme = m.ink
end sub

sub back()
  drop()
  screen = m.stack.peek()
  screen.visible = true
  onDress()
  screen.callFunc("enter", false)
end sub

' The menu and the clock follow the screen shown
sub onDress()
  if m.stack.count() = 0 then return
  screen = m.stack.peek()
  m.rail.visible = screen.menu <> "" and m.rail.items <> invalid
  m.clock.visible = screen.clock <> ""
  if screen.clock <> "" then m.clock.color = screen.clock
end sub

sub onGo(event as object)
  go = event.getData()
  if go.open <> invalid then
    add(go.open, go.params)
  else if go.replace <> invalid then
    drop()
    add(go.replace, go.params)
  else if go.page <> invalid then
    openPage(go.page)
  else if go.back = true then
    back()
  else if go.start = true then
    root("Opening", { message: "" })
    start()
  else if go.connect = true then
    root("Connect", {})
  else if go.address = true then
    root("Address", {})
  else if go.look <> invalid then
    m.api.save = { look: go.look }
    dress(go.look)
    items = m.rail.items
    m.screens.removeChild(m.rail)
    m.top.removeChild(m.rail)
    m.rail = CreateObject("roSGNode", "Rail")
    m.rail.setFields({ user: m.global.user, items: items, current: "reglages" })
    m.rail.observeField("chosen", "onMenu")
    m.top.insertChild(m.rail, 1)
    root("Settings", { page: "reglages", at: go.look })
  end if
  if go.say <> invalid then say(go.say)
end sub

' ── Menu ────────────────────────────────────────────────

sub onMenu()
  id = m.rail.chosen
  m.rail.open = false
  if id = m.rail.current and m.stack.count() = 1 then
    m.stack.peek().callFunc("enter", false)
  else
    openPage(id)
  end if
end sub

function onKeyEvent(key as string, press as boolean) as boolean
  if not press or m.stack.count() = 0 then return false
  if m.rail.open then
    if key = "right" then
      m.rail.open = false
      m.stack.peek().callFunc("enter", false)
      return true
    end if
    return key <> "back" ' leaves the app
  end if
  if key = "back" and m.stack.count() > 1 then
    back()
    return true
  else if (key = "left" or key = "back") and m.rail.visible then
    m.rail.open = true
    m.rail.setFocus(true)
    return true
  end if
  return false
end function

' ── Clock, a word to the viewer ─────────────────────────

sub tick()
  m.clock.text = hourAt(nowSeconds())
end sub

sub say(text as string)
  t = ink()
  m.toast.removeChildrenIndex(m.toast.getChildCount(), 0)
  pill = art(m.toast, "panel-" + t.name + ".9", [0, 0, 100, 88])
  label = words(m.toast, text, 28, "SemiBold", t.label, 44, 0, 88)
  pill.width = widthOf(label) + 88
  m.toast.translation = [960 - pill.width / 2, 24]
  glide("toast", 0.2, [[m.toast, "opacity", 1.0], [m.toast, "translation", [960 - pill.width / 2, 44]]])
  later("toast", 2 + text.len() / 22, "hush") ' (time to read it)
end sub

sub hush()
  glide("toast", 0.3, [[m.toast, "opacity", 0.0]])
end sub
