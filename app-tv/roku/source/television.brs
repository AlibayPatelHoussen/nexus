' What this television is and what it plays (../API.md, `caps`)

function televisionInfo() as object
  device = CreateObject("roDeviceInfo")
  name = device.getFriendlyName()
  if name = "" then name = "Télévision"
  return { platform: "roku", name: name, model: device.getModelDisplayName(), app: appVersion() }
end function

function appVersion() as string
  info = CreateObject("roAppInfo")
  return info.getValue("major_version") + "." + info.getValue("minor_version")
end function

' What Nexus writes in the app it gives: { addresses, build }
function builtIn() as object
  said = ParseJson(ReadAsciiFile("pkg:/nexus.json"))
  if said = invalid then return {}
  return said
end function

function televisionCaps() as object
  device = CreateObject("roDeviceInfo")
  caps = { containers: ["mp4", "mkv"], video: ["h264"], audio: ["aac", "mp3"], height: 1080, tsHevc: false }
  if video(device, { Codec: "hevc", Profile: "main", Level: "4.1" }) then caps.video.push("hevc")
  if video(device, { Codec: "hevc", Profile: "main 10", Level: "4.1" }) then caps.video.push("hevc10")
  if video(device, { Codec: "vp9", Profile: "profile 0" }) then
    caps.video.push("vp9")
    caps.containers.push("webm")
  end if
  if video(device, { Codec: "vp9", Profile: "profile 2" }) then caps.video.push("vp910")
  if video(device, { Codec: "av1", Profile: "main", Level: "5.1" }) then caps.video.push("av1")
  if video(device, { Codec: "av1", Profile: "main 10", Level: "5.1" }) then caps.video.push("av110")
  if video(device, { Codec: "mpeg2" }) then caps.video.push("mpeg2")
  ' Dolby and DTS: decoded by the television, or passed on to the amplifier
  for each codec in ["ac3", "eac3", "dts"]
    if device.canDecodeAudio({ Codec: codec, ChCnt: 6 }).result = true or device.canDecodeAudio({ Codec: codec, ChCnt: 6, PassThru: 1 }).result = true then caps.audio.push(codec)
  end for
  if device.canDecodeAudio({ Codec: "aac", ChCnt: 6 }).result = true then caps.audio.push("aac6")
  for each codec in ["flac", "opus", "vorbis"]
    if device.canDecodeAudio({ Codec: codec, ChCnt: 2 }).result = true then caps.audio.push(codec)
  end for
  if device.canDecodeAudio({ Codec: "lpcm", ChCnt: 2 }).result = true then caps.audio.push("pcm")
  mode = device.getVideoMode()
  if mode.left(4) = "2160" then caps.height = 2160
  return caps
end function

function video(device as object, what as object) as boolean
  what.Container = "mp4"
  return device.canDecodeVideo(what).result = true
end function
