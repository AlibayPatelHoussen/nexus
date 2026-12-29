' What every screen and piece draws with: nodes, round shapes, texts, icons, moves (DESIGN.md)

' A node with its fields, at the end of `parent`
function put(parent as dynamic, kind as string, fields = {} as object) as object
  node = CreateObject("roSGNode", kind)
  node.setFields(fields)
  if parent <> invalid then parent.appendChild(node)
  return node
end function

' The colours in use (App sets them; read once per component)
function ink() as object
  if m.ink = invalid then m.ink = m.global.theme
  return m.ink
end function

' A picture of the app
function art(parent as dynamic, name as string, at as object, colour = "0xFFFFFFFF" as string) as object
  return put(parent, "Poster", { uri: "pkg:/images/" + name + ".png", loadSync: true, translation: [at[0], at[1]], width: at[2], height: at[3], blendColor: colour })
end function

' A round shape of radius `r` (images/round-*.9.png, tinted)
function shape(parent as dynamic, r as integer, at as object, colour as string) as object
  return art(parent, "round-" + r.toStr() + ".9", at, colour)
end function

' InterDisplay in "Regular", "Medium", "SemiBold" or "Bold"
function face(weight as string, size as integer) as object
  if m.faces = invalid then m.faces = {}
  key = weight + size.toStr()
  if m.faces[key] = invalid then
    m.faces[key] = CreateObject("roSGNode", "Font")
    m.faces[key].setFields({ uri: "pkg:/fonts/InterDisplay-" + weight + ".otf", size: size })
  end if
  return m.faces[key]
end function

' A text at x, y with the line height of the design. more: w (cut with …), lines (several lines, needs w), align, node (extra fields)
function words(parent as dynamic, text as string, size as integer, weight as string, colour as string, x as float, y as float, line as float, more = {} as object) as object
  tall = Cint(size * 1.21) ' what the font takes by itself
  label = put(parent, "Label", { text: text, font: face(weight, size), color: colour, translation: [Cint(x), Cint(y + (line - tall) / 2)] })
  if more.w <> invalid then label.width = more.w
  if more.align <> invalid then label.horizAlign = more.align
  if more.lines <> invalid then
    ' (one by one, in this order, a whole number of pixels between the lines, never negative: a television draws one line less)
    label.wrap = true
    label.maxLines = more.lines
    label.lineSpacing = clamp(line - tall, 0, line)
  end if
  return label
end function

' (measured while it is shown: a hidden node may have no size on a television)
function widthOf(node as object) as float
  return node.localBoundingRect().width
end function

' Moves fields of this component's nodes together: [[node, "opacity", 1.0], …]. A move of the same name still running stops where it is.
sub glide(name as string, seconds as float, moves as object, done = "" as string)
  if m.glides = invalid then m.glides = {}
  if m.glides[name] <> invalid then
    m.glides[name].control = "stop"
    m.top.removeChild(m.glides[name])
  end if
  anim = CreateObject("roSGNode", "Animation")
  anim.duration = seconds
  for each move in moves
    ' (looked for by its id, among the nodes of the pieces inside too: an id no other node has)
    if move[0].id = "" then move[0].id = "glide" + Rnd(30000).toStr() + "x" + Rnd(30000).toStr()
    kind = "FloatFieldInterpolator"
    if type(move[2]) = "roArray" then kind = "Vector2DFieldInterpolator"
    part = anim.createChild(kind)
    part.setFields({ key: [0.0, 1.0], keyValue: [move[0][move[1]], move[2]], fieldToInterp: move[0].id + "." + move[1] })
  end for
  if done <> "" then anim.observeField("state", done)
  m.top.appendChild(anim)
  m.glides[name] = anim
  anim.control = "start"
end sub

' Calls `done` after a while; asked again before, it starts from zero
sub later(name as string, seconds as float, done as string, repeat = false as boolean)
  if m.timers = invalid then m.timers = {}
  timer = m.timers[name]
  if timer = invalid then
    timer = CreateObject("roSGNode", "Timer")
    timer.observeField("fire", done)
    m.timers[name] = timer
  end if
  timer.control = "stop"
  timer.setFields({ duration: seconds, repeat: repeat })
  timer.control = "start"
end sub

sub never(name as string)
  if m.timers <> invalid and m.timers[name] <> invalid then m.timers[name].control = "stop"
end sub

' A picture kept by Nexus, for this address
function remote(uri as dynamic) as string
  if uri = invalid or uri = "" then return ""
  if uri.left(1) = "/" then return m.global.address + uri
  return uri
end function

function clamp(value as float, low as float, high as float) as float
  if value < low then return low
  if value > high then return high
  return value
end function

' « 21:52 », in the television's time zone (seconds since 1970)
function hourAt(seconds as integer) as string
  moment = CreateObject("roDateTime")
  moment.fromSeconds(seconds)
  moment.toLocalTime()
  return moment.getHours().toStr() + ":" + two(moment.getMinutes())
end function

function two(n as integer) as string
  if n < 10 then return "0" + n.toStr()
  return n.toStr()
end function

' « 25:06 », « 1:04:12 »
function stamp(seconds as float) as string
  s = Int(seconds)
  if s < 0 then s = 0
  h = s \ 3600
  if h > 0 then return h.toStr() + ":" + two((s mod 3600) \ 60) + ":" + two(s mod 60)
  return (s \ 60).toStr() + ":" + two(s mod 60)
end function

function nowSeconds() as integer
  return CreateObject("roDateTime").asSeconds()
end function
