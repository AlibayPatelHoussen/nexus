' The colours of DESIGN.md, as Roku writes them: 0xRRGGBBAA
function themeOf(dark as boolean) as object
  if dark then return {
    dark: true, name: "dark"
    bg: "0x1C1C1EFF", surface: "0x2C2C2EFF", plate: "0x3A3A3DFF"
    label: "0xF5F5F7FF", label2: "0xB4B4BAFF"
    fill: "0x78788042", button: "0x78788042", sep: "0xFFFFFF1A", on: "0xFFFFFF33", icon: "0xFFFFFFD1", pill: "0xFFFFFF3D"
    ring: "0xFFFFFFFF", focusBg: "0xFFFFFFFF", focusFg: "0x111113FF"
    red: "0xFF6961FF", green: "0x30D158FF", heart: "0xFF453AFF"
    lift: 1.0
  }
  return {
    dark: false, name: "light"
    bg: "0xF5F5F7FF", surface: "0xFFFFFFFF", plate: "0xE3E3E8FF"
    label: "0x1D1D1FFF", label2: "0x5F5F65FF"
    fill: "0x78788024", button: "0xE4E4E9E6", sep: "0x3C3C4329", on: "0x00000014", icon: "0x3A3A3EFF", pill: "0x0000001A"
    ring: "0x0071E3FF", focusBg: "0x0071E3FF", focusFg: "0xFFFFFFFF"
    red: "0xD70015FF", green: "0x34C759FF", heart: "0xFF453AFF"
    lift: 0.55
  }
end function

' « Auto »: dark in the evening and at night (the television's own clock)
function isDark(look as string) as boolean
  if look = "clair" then return false
  if look = "sombre" then return true
  now = CreateObject("roDateTime")
  now.toLocalTime()
  return now.getHours() < 8 or now.getHours() >= 19
end function
