' Asks Nexus (components/Api answers): `done` is called with the request, whose ok, status, error, code, data and rows are set.
' more.body: what is sent, written as text here (a Roku keeps its names in small letters: Nexus reads them all the same).
' The request travels inside { question: }: a field that holds a node itself is told again at each change of that node, so
' that its own answer would have it asked again, without end
function ask(path as string, done as string, more = {} as object) as object
  request = CreateObject("roSGNode", "Request")
  request.path = path
  if more.body <> invalid then more.body = FormatJson(more.body)
  request.setFields(more)
  request.observeField("done", done)
  m.global.api.request = { question: request }
  return request
end function

' Tells Nexus something, whose answer changes nothing here; the pages asked next already know it
sub tell(path as string, body as object, method = "POST" as string)
  request = CreateObject("roSGNode", "Request")
  request.setFields({ path: path, method: method, body: FormatJson(body), timeout: 8, first: true })
  m.global.api.request = { question: request }
end sub

function urlPart(text as string) as string
  return text.encodeUriComponent()
end function
