package app.nexus.tv

import android.view.KeyEvent

/** What the remote control asks (Back has its own way: MainActivity) */
enum class Key { Up, Down, Left, Right, Ok, Toggle, Play, Pause, Stop, Rewind, Forward, Previous, Next, ChannelUp, ChannelDown, Panel, Info, Menu, Erase }

fun keyOf(code: Int): Key? = when (code) {
    KeyEvent.KEYCODE_DPAD_UP -> Key.Up
    KeyEvent.KEYCODE_DPAD_DOWN -> Key.Down
    KeyEvent.KEYCODE_DPAD_LEFT -> Key.Left
    KeyEvent.KEYCODE_DPAD_RIGHT -> Key.Right
    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A -> Key.Ok
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> Key.Toggle
    KeyEvent.KEYCODE_MEDIA_PLAY -> Key.Play
    KeyEvent.KEYCODE_MEDIA_PAUSE -> Key.Pause
    KeyEvent.KEYCODE_MEDIA_STOP -> Key.Stop
    KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD, KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD -> Key.Rewind
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD, KeyEvent.KEYCODE_MEDIA_STEP_FORWARD -> Key.Forward
    KeyEvent.KEYCODE_MEDIA_PREVIOUS -> Key.Previous
    KeyEvent.KEYCODE_MEDIA_NEXT -> Key.Next
    KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> Key.ChannelUp
    KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> Key.ChannelDown
    KeyEvent.KEYCODE_CAPTIONS, KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK -> Key.Panel
    KeyEvent.KEYCODE_INFO -> Key.Info
    KeyEvent.KEYCODE_MENU -> Key.Menu
    KeyEvent.KEYCODE_DEL -> Key.Erase
    else -> null
}
