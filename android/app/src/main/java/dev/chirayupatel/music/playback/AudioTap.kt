package dev.chirayupatel.music.playback

import android.content.Context
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.min

/**
 * The sound this app's own player is making, for the full player's visualizers: the last second or
 * so of it on its way to the speaker, each stretch with the time it will be heard. The visualizer
 * takes the stretch that's being heard now, so what's drawn is what you hear (Bluetooth's delay
 * included). The player's audio sink fills it (see [TapRenderersFactory]), only while a visualizer
 * is listening; nothing older is kept and nothing leaves the phone.
 */
object AudioTap {
    private const val CAP = 1 shl 16      // frames kept: about 1.4 s at 48 kHz
    private const val MASK = (CAP - 1).toLong()
    private const val ANCHORS = 512       // buffers remembered: where each starts, and when it's heard

    private val lock = Any()
    private val left = FloatArray(CAP)
    private val right = FloatArray(CAP)
    private var written = 0L              // frames written since the last flush
    private val anchorFrame = LongArray(ANCHORS)
    private val anchorUs = LongArray(ANCHORS)
    private var anchors = 0L
    private var rate = 0

    // the player's clock, as the sink last told it, and when
    @Volatile private var clockUs = Long.MIN_VALUE
    @Volatile private var clockAt = 0L
    @Volatile private var running = false

    /** True while a visualizer is showing this player's sound; the sink only copies samples then. */
    @Volatile var listening = false

    /**
     * The [n] frames being heard now, centred on this moment, into [l] and [r] (the same samples twice
     * for mono). Returns the sample rate, or 0 when there's nothing to hear.
     */
    fun window(n: Int, l: FloatArray, r: FloatArray): Int = synchronized(lock) {
        val rate = rate
        if (rate <= 0 || n <= 0 || anchors == 0L || written < n) return 0
        val t = now() ?: return 0
        // the last buffer to start by then (or the oldest still remembered)
        val oldest = max(0L, anchors - ANCHORS)
        var k = anchors - 1
        while (k > oldest && anchorUs[(k % ANCHORS).toInt()] > t) k--
        val a = (k % ANCHORS).toInt()
        val centre = anchorFrame[a] + (t - anchorUs[a]) * rate / 1_000_000L
        val start = (centre - n / 2).coerceIn(max(0L, written - CAP), written - n)
        for (j in 0 until n) {
            val i = ((start + j) and MASK).toInt()
            l[j] = left[i]; r[j] = right[i]
        }
        rate
    }

    /** Where the player is now: its last word, moved on by the time since while it plays. */
    private fun now(): Long? {
        val c = clockUs
        if (c == Long.MIN_VALUE) return null
        if (!running) return c
        val since = (SystemClock.elapsedRealtimeNanos() - clockAt) / 1000
        return c + min(since, 250_000L)
    }

    /** A new stream begins (a track of another format): what's kept is of the last one, so it goes. */
    internal fun restart(sampleRate: Int) = synchronized(lock) { rate = max(0, sampleRate); written = 0; anchors = 0 }

    internal fun clear() = synchronized(lock) { written = 0; anchors = 0 }

    internal fun clock(us: Long) {
        if (us == AudioSink.CURRENT_POSITION_NOT_SET) return
        clockUs = us
        clockAt = SystemClock.elapsedRealtimeNanos()
    }

    internal fun running(on: Boolean) { running = on }

    /** A buffer on its way to the speaker, heard from [us] on the player's clock. */
    internal fun add(buffer: ByteBuffer, encoding: Int, channels: Int, us: Long) {
        val bytes = when (encoding) {
            C.ENCODING_PCM_16BIT -> 2
            C.ENCODING_PCM_FLOAT, C.ENCODING_PCM_32BIT -> 4
            C.ENCODING_PCM_24BIT -> 3
            C.ENCODING_PCM_8BIT -> 1
            else -> return   // not plain PCM (passed through to the speaker): nothing to look at
        }
        if (channels <= 0) return
        val b = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val step = bytes * channels
        if (b.remaining() % step != 0) return   // not whole frames of this format: not to be trusted
        val frames = b.remaining() / step
        if (frames <= 0) return
        synchronized(lock) {
            if (rate <= 0) return
            val a = (anchors % ANCHORS).toInt()
            anchorFrame[a] = written; anchorUs[a] = us; anchors++
            var p = b.position()
            for (f in 0 until frames) {
                val i = ((written + f) and MASK).toInt()
                val l = sample(b, p, encoding)
                left[i] = l
                right[i] = if (channels > 1) sample(b, p + bytes, encoding) else l
                p += step
            }
            written += frames
        }
    }

    private fun sample(b: ByteBuffer, at: Int, encoding: Int): Float = when (encoding) {
        C.ENCODING_PCM_16BIT -> b.getShort(at) / 32768f
        C.ENCODING_PCM_FLOAT -> b.getFloat(at)
        C.ENCODING_PCM_32BIT -> b.getInt(at) / 2147483648f
        C.ENCODING_PCM_24BIT -> ((b.get(at).toInt() and 0xff) or ((b.get(at + 1).toInt() and 0xff) shl 8) or (b.get(at + 2).toInt() shl 16)) / 8388608f
        C.ENCODING_PCM_8BIT -> ((b.get(at).toInt() and 0xff) - 128) / 128f
        else -> 0f
    }
}

/** ExoPlayer's usual renderers, with [AudioTap] listening in on the audio on its way out. */
@OptIn(UnstableApi::class)
class TapRenderersFactory(context: Context) : DefaultRenderersFactory(context) {
    override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink? =
        super.buildAudioSink(context, enableFloatOutput, enableAudioTrackPlaybackParams)?.let(::TapSink)
}

/**
 * Passes everything on to the real sink, and copies what it's given to [AudioTap] on the way. A new
 * format (the next track's, say) is taken up only from the first new buffer after it's announced,
 * and the first 100 ms of it aren't copied, so the end of the last track is never read as the new
 * format: a visualizer misses a moment rather than drawing a burst of noise.
 */
@OptIn(UnstableApi::class)
private class TapSink(sink: AudioSink) : ForwardingAudioSink(sink) {
    private var encoding = C.ENCODING_INVALID
    private var channels = 0
    private var pending: Format? = null
    private var skipUntilUs = Long.MIN_VALUE
    private var last: ByteBuffer? = null
    private var lastUs = Long.MIN_VALUE

    override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
        super.configure(inputFormat, specifiedBufferSize, outputChannels)
        pending = inputFormat
    }

    override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        // A buffer the sink couldn't take all of comes back again, the same one at the same time: copy it once.
        if (buffer !== last || presentationTimeUs != lastUs) {
            last = buffer; lastUs = presentationTimeUs
            pending?.let { f ->
                pending = null
                val pcm = f.sampleMimeType == MimeTypes.AUDIO_RAW
                encoding = if (pcm) f.pcmEncoding else C.ENCODING_INVALID
                channels = f.channelCount
                AudioTap.restart(if (pcm) f.sampleRate else 0)
                skipUntilUs = presentationTimeUs + 100_000L
            }
            if (AudioTap.listening && presentationTimeUs >= skipUntilUs) AudioTap.add(buffer, encoding, channels, presentationTimeUs)
        }
        return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    }

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long =
        super.getCurrentPositionUs(sourceEnded).also(AudioTap::clock)

    override fun play() { super.play(); AudioTap.running(true) }
    override fun pause() { super.pause(); AudioTap.running(false) }
    override fun flush() { super.flush(); last = null; AudioTap.clear() }
    override fun reset() { super.reset(); last = null; AudioTap.running(false); AudioTap.clear() }
}
