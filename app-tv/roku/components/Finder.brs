sub init()
  m.top.functionName = "look"
end sub

sub look()
  own = CreateObject("roDeviceInfo").getConnectionInfo().ip
  if own <> invalid and own.split(".").count() = 4 then
    parts = own.split(".")
    near = parts[0] + "." + parts[1] + "." + parts[2] + "."
    me = parts[3].toInt()
    ' The closest numbers first: a home server and a television often stand near each other, or low
    order = []
    for i = 1 to 254
      if i <> me then order.push(i)
    end for
    port = CreateObject("roMessagePort")
    first = 0
    while first < order.count()
      asked = {}
      for i = first to first + 23
        if i < order.count() then
          http = CreateObject("roUrlTransfer")
          http.setMessagePort(port)
          host = "http://" + near + order[i].toStr() + ":3001"
          http.setUrl(host + "/api/health")
          if http.asyncGetToString() then asked[http.getIdentity().toStr()] = { http: http, host: host }
        end if
      end for
      listen(port, asked)
      first = first + 24
    end while
  end if
  m.top.over = true
end sub

sub listen(port as object, asked as object)
  clock = CreateObject("roTimespan")
  while asked.count() > 0 and clock.totalMilliseconds() < 1300
    msg = wait(100, port)
    if type(msg) = "roUrlEvent" and msg.getInt() = 1 then
      key = msg.getSourceIdentity().toStr()
      one = asked[key]
      asked.delete(key)
      if one <> invalid and msg.getResponseCode() = 200 then
        said = ParseJson(msg.getString(), "i")
        if type(said) = "roAssociativeArray" and said.status = "ok" and said.startedAt <> invalid then m.top.found = one.host
      end if
    end if
  end while
  for each key in asked
    asked[key].http.asyncCancel()
  end for
end sub
