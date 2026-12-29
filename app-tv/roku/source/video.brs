' What the player and the channels share: the video node, what it is given

function videoNode() as object
  ' (the app draws the controls and the subtitles itself)
  return put(m.top, "Video", { width: 1920, height: 1080, enableUI: false, enableTrickPlay: false, suppressCaptions: true, seekMode: "accurate", visible: false })
end function

' What the television says of a video that failed (for Nexus' log)
function whyNot() as string
  said = [m.video.state, "at " + m.video.position.toStr()]
  for each field in ["errorCode", "errorMsg", "errorStr"]
    value = m.video[field]
    if value <> invalid and value.toStr() <> "" then said.push(value.toStr())
  end for
  return said.join(" · ").left(300)
end function

function contentOf(url as string, format as string, title as string) as object
  if format = "webm" then format = "mkv" ' (the same family; Roku has one name for both)
  content = CreateObject("roSGNode", "ContentNode")
  ' The pieces of a playlist carry their token already: the playlist's must not be added to it
  content.setFields({ url: remote(url), streamFormat: format, title: title, forwardQueryStringParams: false })
  if content.url.left(5) = "https" then
    content.setFields({ httpCertificatesFile: "common:/certs/ca-bundle.crt" })
    content.setCertificatesFile("common:/certs/ca-bundle.crt")
  end if
  return content
end function
