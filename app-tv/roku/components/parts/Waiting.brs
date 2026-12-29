sub init()
  m.top.visible = false
  m.shapes = put(m.top, "Group", { id: "shapes" })
  m.breath = CreateObject("roSGNode", "Animation")
  m.breath.setFields({ duration: 1.8, repeat: true, easeFunction: "inOutQuad" })
  part = m.breath.createChild("FloatFieldInterpolator")
  part.setFields({ key: [0.0, 0.5, 1.0], keyValue: [1.0, 0.5, 1.0], fieldToInterp: "shapes.opacity" })
  m.top.appendChild(m.breath)
end sub

sub draw()
  m.shapes.removeChildrenIndex(m.shapes.getChildCount(), 0)
  sizes = { poster: [250, 375, 36], wide: [410, 231, 32], video: [380, 214, 40], episode: [380, 214, 40], channel: [320, 180, 34] }
  for each row in m.top.rows
    how = sizes[row[1]]
    x = m.top.left
    while x < 1920
      shape(m.shapes, 22, [x, row[0], how[0], how[1]], ink().fill)
      x = x + how[0] + how[2]
    end while
  end for
end sub

sub onOn()
  if m.top.on then
    later("on", 0.3, "appear")
  else
    never("on")
    m.top.visible = false
    m.breath.control = "stop"
  end if
end sub

sub appear()
  m.top.visible = true
  m.breath.control = "start"
end sub
