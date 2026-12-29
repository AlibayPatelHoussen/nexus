' Asks Nexus (components/Api answers): `done` is called with the request, whose ok, status, error, code, data and rows are set
function ask(path as string, done as string, more = {} as object) as object
  request = CreateObject("roSGNode", "Request")
  request.path = path
  request.setFields(more)
  request.observeField("done", done)
  m.global.api.request = request
  return request
end function

' Tells Nexus something, whose answer changes nothing here; the pages asked next already know it
sub tell(path as string, body as object, method = "POST" as string)
  request = CreateObject("roSGNode", "Request")
  request.setFields({ path: path, method: method, body: body, timeout: 8, first: true })
  m.global.api.request = request
end sub

function urlPart(text as string) as string
  return text.encodeUriComponent()
end function
