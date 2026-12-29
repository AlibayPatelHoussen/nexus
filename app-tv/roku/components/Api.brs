sub init()
  m.top.functionName = "listen"
end sub

sub listen()
  m.port = CreateObject("roMessagePort")
  m.time = CreateObject("roTimespan")
  m.store = CreateObject("roRegistrySection", "nexus")
  m.jobs = {}
  m.held = [] ' questions waiting for a new access token
  m.changes = 0 ' changes on their way (source/ask.brs, tell): what is read next waits for them
  m.after = []
  m.access = ""
  m.address = kept("address")
  m.refresh = kept("refresh")
  m.top.observeField("request", m.port)
  m.top.observeField("save", m.port)
  m.top.saved = { address: m.address, refresh: m.refresh <> "", look: kept("look") }
  m.top.ready = true
  while true
    pause = 0
    if m.jobs.count() > 0 then pause = 250
    msg = wait(pause, m.port)
    if type(msg) = "roSGNodeEvent" then
      if msg.getField() = "save" then keep(msg.getData()) else receive(msg.getData())
    else if type(msg) = "roUrlEvent" then
      received(msg)
    end if
    tooLate()
  end while
end sub

' ── Kept on the television ──────────────────────────────

function kept(key as string) as string
  if m.store.exists(key) then return m.store.read(key)
  return ""
end function

sub keep(values as object)
  for each key in values
    value = values[key]
    if value = "" then m.store.delete(key) else m.store.write(key, value)
    if key = "address" then m.address = value
    if key = "refresh" then
      m.refresh = value
      m.access = ""
    end if
  end for
  m.store.flush()
end sub

' ── Questions ───────────────────────────────────────────

sub receive(request as object)
  asked = request.getFields()
  job = { request: request, asked: asked }
  if asked.first then
    m.changes = m.changes + 1
  else if m.changes > 0 and asked.method = "GET" then
    m.after.push(job)
    return
  end if
  send(job)
end sub

' job: { request, asked (its fields), again (already sent once with a new token), renew (the session itself) }
sub send(job as object)
  request = job.request
  host = m.address
  if request <> invalid then
    asked = job.asked
    if asked.host <> "" then
      host = asked.host
    else if asked.path.left(13) <> "/api/auth/tv/" and m.access = "" and m.refresh <> "" then
      m.held.push(job)
      renew()
      return
    end if
  else
    asked = { method: "POST", path: "/api/auth/refresh", body: { refreshToken: m.refresh }, timeout: 20 }
  end if
  http = CreateObject("roUrlTransfer")
  http.setMessagePort(m.port)
  http.setUrl(host + asked.path)
  if host.left(5) = "https" then
    http.setCertificatesFile("common:/certs/ca-bundle.crt")
    http.initClientCertificates()
  end if
  http.retainBodyOnError(true)
  http.enableEncodings(true)
  if m.access <> "" and (request = invalid or asked.host = "") then http.addHeader("Authorization", "Bearer " + m.access)
  sent = false
  if asked.method = "POST" then
    body = asked.body
    if body = invalid then body = {}
    if body.refreshToken = "me" then body.refreshToken = m.refresh ' « Se déconnecter »: the screens never hold it
    http.addHeader("Content-Type", "application/json")
    sent = http.asyncPostFromString(FormatJson(body))
  else
    if asked.method <> "GET" then http.setRequest(asked.method)
    sent = http.asyncGetToString()
  end if
  job.http = http
  job.make = asked.make
  job.until = m.time.totalMilliseconds() + asked.timeout * 1000
  if sent then m.jobs[http.getIdentity().toStr()] = job else over(job, 0, "")
end sub

sub received(msg as object)
  key = msg.getSourceIdentity().toStr()
  job = m.jobs[key]
  if job = invalid or msg.getInt() <> 1 then return
  m.jobs.delete(key)
  over(job, msg.getResponseCode(), msg.getString())
end sub

sub tooLate()
  now = m.time.totalMilliseconds()
  for each key in m.jobs.keys()
    job = m.jobs[key]
    if job.until < now then
      m.jobs.delete(key)
      job.http.asyncCancel()
      over(job, 0, "")
    end if
  end for
end sub

' ── Answers ─────────────────────────────────────────────

sub over(job as object, status as integer, text as string)
  said = invalid
  if text <> "" then said = ParseJson(text)
  if type(said) <> "roAssociativeArray" then said = {}
  if job.renew = true then
    renewed(status, said)
    return
  end if
  if status = 401 and said.code = invalid and m.refresh <> "" and job.again <> true and job.asked.host = "" then
    m.access = ""
    job.again = true
    m.held.push(job)
    renew()
    return
  end if
  tellRequest(job, status, said, job.make)
end sub

sub tellRequest(job as object, status as integer, said as object, make as dynamic)
  good = status >= 200 and status < 300 and said.success <> false
  data = said.data
  ' (/api/health answers without « data »)
  if data = invalid then data = said
  if type(data) = "roArray" then data = { list: data }
  if type(data) <> "roAssociativeArray" then data = {}
  answer = { ok: good, status: status, error: "", code: "" }
  if not good then
    if said.code <> invalid then answer.code = said.code
    if said.error <> invalid then
      answer.error = said.error
    else if status <= 0 then
      answer.error = "Nexus ne répond pas. Vérifie la connexion de la télévision."
    else
      answer.error = "Nexus a eu un problème (" + status.toStr() + "). Réessaie dans un moment."
    end if
  else if make <> invalid and make <> "" then
    rows = built(make, data)
    if rows <> invalid then answer.rows = rows
  end if
  answer.data = data
  job.request.setFields(answer)
  job.request.done = true
  if job.asked.first then
    m.changes = m.changes - 1
    if m.changes > 0 then return
    waiting = m.after
    m.after = []
    for each other in waiting
      send(other)
    end for
  end if
end sub

' ── The session ─────────────────────────────────────────

sub renew()
  if m.renewing = true then return
  m.renewing = true
  send({ renew: true })
end sub

sub renewed(status as integer, said as object)
  m.renewing = false
  waiting = m.held
  m.held = []
  if status = 200 and said.data <> invalid and said.data.accessToken <> invalid then
    m.access = said.data.accessToken
    for each job in waiting
      send(job)
    end for
    return
  end if
  if status = 401 then
    keep({ refresh: "" })
    m.top.signedOut = true
  end if
  for each job in waiting
    tellRequest(job, status, said, "")
  end for
end sub

' ── What the screens receive ────────────────────────────

' Rows of cards made here, not on the thread that draws; the rest stays in `data`
function built(make as string, data as object) as dynamic
  if make = "code" then
    ' The QR code comes as a picture in base64
    bytes = CreateObject("roByteArray")
    bytes.fromBase64String(data.qr)
    data.qr = "tmp:/qr-" + data.code + ".png"
    bytes.writeFile(data.qr)
    return invalid
  end if
  if make = "poll" then
    if data.status = "ok" then
      keep({ refresh: data.refreshToken })
      m.access = data.accessToken
      data.delete("refreshToken")
      data.delete("accessToken")
    end if
    return invalid
  end if
  root = CreateObject("roSGNode", "ContentNode")
  if make = "list" then
    for each card in data.items
      addCard(root, card, data.style)
    end for
    data.delete("items")
  else if make = "live" then
    data.logo = whole(data.logo)
    if data.row = invalid then return invalid
    row = root.createChild("CardContent")
    row.setFields({ title: "", look: "zap", shelf: { id: "zap", title: data.row.title, style: "zap" } })
    for each card in data.row.items
      addCard(row, card, "zap")
    end for
    data.row = data.row.title
  else if make = "episodes" then
    addEpisodes(root, data.episodes)
    data.delete("episodes")
  else
    if make = "title" then
      dress(data.card)
      if data.episodes <> invalid and data.episodes.count() > 0 then addEpisodes(root, data.episodes)
      data.delete("episodes")
    end if
    if data.hero <> invalid then
      for each card in data.hero
        dress(card)
      end for
    end if
    if data.shelves = invalid then data.shelves = []
    for each shelf in data.shelves
      row = root.createChild("CardContent")
      row.setFields({ title: shelf.title, look: shelf.style, shelf: { id: shelf.id, title: shelf.title, style: shelf.style, flag: whole(shelf.flag) } })
      for each card in shelf.items
        addCard(row, card, shelf.style)
      end for
      if shelf.more <> invalid then addCard(row, { act: "list", title: "Tout voir", more: shelf.more }, "more")
    end for
    data.delete("shelves")
  end if
  return root
end function

sub addEpisodes(root as object, episodes as object)
  row = root.createChild("CardContent")
  row.setFields({ title: "", look: "episode", shelf: { id: "episodes", title: "", style: "episode" } })
  for each episode in episodes
    episode.act = "play"
    addCard(row, episode, "episode")
  end for
end sub

sub addCard(row as object, card as object, look as string)
  dress(card)
  child = row.createChild("CardContent")
  child.setFields({ look: look, card: card })
end sub

' The pictures' whole addresses
sub dress(card as object)
  for each key in ["poster", "wide", "back", "logo", "still", "flag"]
    if card[key] <> invalid then card[key] = whole(card[key])
  end for
end sub

function whole(address as dynamic) as string
  if address = invalid then return ""
  if address.left(1) = "/" then return m.address + address
  return address
end function
