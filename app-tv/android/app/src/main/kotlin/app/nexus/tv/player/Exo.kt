package app.nexus.tv.player

import android.content.Context
import android.view.SurfaceView
import android.view.View
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import app.nexus.tv.net.Sound
import app.nexus.tv.ui.at
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** Google's player (Media3), without its interface */
@OptIn(UnstableApi::class)
class Exo(context: Context, http: OkHttpClient, private val told: (Told, String) -> Unit) : Video, Player.Listener {
    // (Nexus holds the question for a part it is still converting)
    private val patient = http.newBuilder().readTimeout(60, TimeUnit.SECONDS).build()
    private val player = ExoPlayer.Builder(context, DefaultRenderersFactory(context).setEnableDecoderFallback(true))
        .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(patient)))
        .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
        .setHandleAudioBecomingNoisy(true)
        .build()

    /** Width over height of the picture, as it is meant to be seen */
    private var shape by mutableFloatStateOf(16 / 9f)
    private var awake by mutableStateOf(false)
    private var want: Sound? = null
    private var live = false
    private var given = false

    override var seen by mutableStateOf(false)
        private set
    override val position get() = player.currentPosition / 1000.0
    override val duration get() = if (player.duration == C.TIME_UNSET) 0.0 else player.duration / 1000.0
    override var paused
        get() = !player.playWhenReady
        set(value) { player.playWhenReady = !value }

    init {
        player.addListener(this)
        // (Nexus sends the words apart, the app writes them)
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
    }

    override fun play(url: String, format: String, from: Double?) {
        val item = MediaItem.Builder().setUri(url).setMimeType(if (format == "hls") MimeTypes.APPLICATION_M3U8 else null)
            // (never faster or slower to come nearer to « now »)
            .setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f).build()).build()
        live = from == null
        given = true
        seen = false
        if (from == null) player.setMediaItem(item) else player.setMediaItem(item, (from * 1000).toLong())
        player.prepare()
        player.playWhenReady = true
    }

    override fun seek(to: Double) = player.seekTo((to * 1000).toLong())

    override fun stop() {
        given = false
        seen = false
        player.stop()
        player.clearMediaItems()
    }

    override fun release() = player.release()

    override fun sound(want: Sound?) {
        this.want = want
        pick(player.currentTracks)
    }

    private fun pick(tracks: Tracks) {
        val want = want ?: return
        val sounds = tracks.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (sounds.size < 2) return
        val one = if (sounds.size == want.count) sounds.getOrNull(want.index) else sounds.firstOrNull { it.getTrackFormat(0).language?.lowercase() in want.langs }
        if (one == null || one.isSelected) return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setOverrideForType(TrackSelectionOverride(one.mediaTrackGroup, 0)).build()
    }

    // ── What the player says ────────────────────────────

    override fun onTracksChanged(tracks: Tracks) = pick(tracks)

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (isPlaying && given) told(Told.Playing, "")
    }

    override fun onPlaybackStateChanged(state: Int) {
        if (!given) return
        if (state == Player.STATE_BUFFERING) told(Told.Waiting, "")
        if (state == Player.STATE_ENDED) told(Told.Over, "")
        // (a jump while it is paused)
        if (state == Player.STATE_READY && paused) told(Told.Playing, "")
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        awake = playWhenReady
        if (given && !playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) told(Told.Paused, "")
    }

    override fun onPlayerError(error: PlaybackException) {
        if (!given) return
        if (live && error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
            // (too late for what it was about to play: from now on)
            player.seekToDefaultPosition()
            player.prepare()
            return
        }
        val causes = generateSequence(error.cause) { it.cause }.take(3).map { "${it.javaClass.simpleName} ${it.message.orEmpty()}" }
        told(Told.Broken, (listOf(error.errorCodeName, "at $position") + causes).joinToString(" · ").replace(Regex("https?://\\S+"), "…").take(300))
    }

    override fun onVideoSizeChanged(size: VideoSize) {
        if (size.width > 0 && size.height > 0) shape = size.width * size.pixelWidthHeightRatio / size.height
    }

    override fun onRenderedFirstFrame() { seen = given }

    @Composable
    override fun Draw() {
        val w = minOf(1920f, 1080 * shape)
        val h = minOf(1080f, 1920 / shape)
        Spacer(Modifier.at(0, 0, 1920, 1080).background(Color.Black))
        AndroidView(
            { SurfaceView(it).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }.also(player::setVideoSurfaceView) },
            Modifier.at((1920 - w) / 2, (1080 - h) / 2, w, h), onRelease = player::clearVideoSurfaceView,
        ) { it.keepScreenOn = awake }
    }
}
