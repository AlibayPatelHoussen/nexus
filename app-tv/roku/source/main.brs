' Opens the app; everything happens in components/App
sub Main()
  screen = CreateObject("roSGScreen")
  port = CreateObject("roMessagePort")
  screen.setMessagePort(port)
  app = screen.createScene("App")
  screen.show()
  app.observeField("quit", port)
  app.setFocus(true)
  while true
    msg = wait(0, port)
    if type(msg) = "roSGScreenEvent" then
      if msg.isScreenClosed() then return
    else if type(msg) = "roSGNodeEvent" then
      return
    end if
  end while
end sub
