@file:SuppressLint("InlinedApi") // (words of newer systems: an older television just never has them)

package app.nexus.tv.player

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodecInfo
import android.media.MediaCodecInfo.CodecProfileLevel
import android.media.MediaCodecList
import android.os.Build
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioCapabilities
import app.nexus.tv.net.Caps

/*
 * What this very television plays, in the words of API.md: Nexus sends the files as they are when it can.
 */

/** A picture decoded by the processor alone stutters on a television: only what has its own chip counts */
private val MediaCodecInfo.ownChip: Boolean
    get() = if (Build.VERSION.SDK_INT >= 29) isHardwareAccelerated else !name.startsWith("OMX.google.") && !name.startsWith("c2.android.") && !name.startsWith("OMX.ffmpeg.")

/** Of a decoder: the words it adds, for the profiles it says it has */
internal fun pictures(type: String, profiles: Set<Int>): List<String> = when (type) {
    "video/hevc" -> words("hevc", profiles, CodecProfileLevel.HEVCProfileMain10, CodecProfileLevel.HEVCProfileMain10HDR10, CodecProfileLevel.HEVCProfileMain10HDR10Plus)
    "video/x-vnd.on2.vp9" -> words("vp9", profiles, CodecProfileLevel.VP9Profile2, CodecProfileLevel.VP9Profile2HDR, CodecProfileLevel.VP9Profile2HDR10Plus)
    "video/av01" -> words("av1", profiles, CodecProfileLevel.AV1ProfileMain10, CodecProfileLevel.AV1ProfileMain10HDR10, CodecProfileLevel.AV1ProfileMain10HDR10Plus)
    "video/x-vnd.on2.vp8" -> listOf("vp8")
    "video/mpeg2" -> listOf("mpeg2")
    else -> emptyList()
}

private fun words(name: String, profiles: Set<Int>, vararg tenBits: Int) = if (tenBits.any { it in profiles }) listOf(name, "${name}10") else listOf(name)

/** Sounds the television decodes; those that go as they are to a receiver or a sound bar come from AudioCapabilities */
private val SOUNDS = mapOf(
    "audio/ac3" to "ac3", "audio/eac3" to "eac3", "audio/vnd.dts" to "dts", "audio/true-hd" to "truehd",
    "audio/opus" to "opus", "audio/vorbis" to "vorbis", "audio/flac" to "flac", "audio/mpeg-l2" to "mp2",
)
private val ENCODINGS = mapOf(AudioFormat.ENCODING_AC3 to "ac3", AudioFormat.ENCODING_E_AC3 to "eac3", AudioFormat.ENCODING_DTS to "dts", AudioFormat.ENCODING_DOLBY_TRUEHD to "truehd")

@OptIn(UnstableApi::class)
fun capsOf(context: Context): Caps {
    val video = linkedSetOf("h264")
    val audio = linkedSetOf("aac", "aac6", "mp3", "pcm")
    var height = 1080
    // (a decoder that describes itself badly is left out)
    for (codec in runCatching { MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos }.getOrDefault(emptyArray())) {
        if (codec.isEncoder) continue
        for (type in codec.supportedTypes) {
            SOUNDS[type.lowercase()]?.let { audio += it }
            if (!type.startsWith("video/") || !codec.ownChip) continue
            val can = runCatching { codec.getCapabilitiesForType(type) }.getOrNull() ?: continue
            video += pictures(type.lowercase(), can.profileLevels.orEmpty().map { it.profile }.toSet())
            if (runCatching { can.videoCapabilities?.isSizeSupported(3840, 2160) }.getOrNull() == true) height = 2160
        }
    }
    val film = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build()
    runCatching { AudioCapabilities.getCapabilities(context, film, null, emptyList()) }.getOrNull()?.let { out ->
        for ((encoding, word) in ENCODINGS) if (out.supportsEncoding(encoding)) audio += word
    }
    val containers = listOf("mp4", "mkv", "ts") + if ("vp8" in video || "vp9" in video) listOf("webm") else emptyList()
    return Caps(containers, video.toList(), audio.toList(), height, tsHevc = "hevc" in video)
}
