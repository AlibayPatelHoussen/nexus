package app.nexus.tv.player

import androidx.compose.runtime.Composable
import app.nexus.tv.net.Sound

/** What becomes of a video: it plays · it waits for more · the television stopped it (a headset unplugged) · it is over · it does not play (and what the player says of it) */
enum class Told { Playing, Waiting, Paused, Over, Broken }

/** What a film or a channel asks of the player of the television. Times in seconds of what it was given. */
interface Video {
    val position: Double
    /** 0: not known. Of a file being converted: what is there so far. */
    val duration: Double
    /** Its picture is there */
    val seen: Boolean
    var paused: Boolean

    /** `from`: null, where it begins by itself (a channel: now) */
    fun play(url: String, format: String, from: Double?)
    fun seek(to: Double)

    /** The sound track to turn on, once the file is read (null: its own choice) */
    fun sound(want: Sound?)
    fun stop()
    fun release()

    /** The picture, over the whole page */
    @Composable
    fun Draw()
}
