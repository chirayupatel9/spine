package dev.chirayupatel.music.device

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import kotlin.math.max

/**
 * The room, through the microphone, for the full player's visualizers while Spotify plays (Spotify
 * plays in its own app, so this one can't hear it). Only if you choose it and allow the microphone,
 * and only while the player is on screen with a visualizer showing. The sound is measured as it
 * comes in and dropped: nothing is recorded, kept or sent anywhere.
 *
 * Opening the microphone is slow, so it happens on the listening thread, never the screen's; and one
 * listener waits for the last to let go, so there's never more than one. [changed] is called (on that
 * thread) whenever [listening] changes, which is only once it really records, and when it stops,
 * including when the microphone goes away under it.
 */
class Microphone(private val context: Context, private val changed: () -> Unit) {
    private val lock = Any()
    private val ring = FloatArray(CAP)
    private var written = 0L
    private var thread: Thread? = null   // the listener that should be running
    private var last: Thread? = null     // the last one started, which the next waits for
    private var live: Thread? = null     // the one recording now

    /** True while it's really recording. */
    val listening: Boolean get() = synchronized(lock) { live != null }

    /** Start listening, unless it already is. Returns at once. */
    fun start() = synchronized(lock) {
        if (thread?.isAlive == true) return@synchronized
        val before = last
        val t = Thread({ listen(before) }, "visualizer-microphone")
        thread = t; last = t
        t.start()
    }

    /** Stop listening: it lets go of the microphone within one read, about 23 ms. */
    fun stop() = synchronized(lock) { thread = null; written = 0 }

    @SuppressLint("MissingPermission")   // checked below, on this thread
    private fun listen(before: Thread?) {
        val me = Thread.currentThread()
        try { before?.join(1000) } catch (e: InterruptedException) { return }
        var rec: AudioRecord? = null
        try {
            if (!current(me) || !allowed(context)) return
            val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
            if (min <= 0) return
            // the sound as it is, where the phone offers that: no noise suppression or level riding
            val source = if (unprocessed()) MediaRecorder.AudioSource.UNPROCESSED else MediaRecorder.AudioSource.MIC
            rec = AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT, max(min, 16384))
            if (rec.state != AudioRecord.STATE_INITIALIZED) return
            rec.startRecording()
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) return
            synchronized(lock) { if (thread !== me) return; live = me }
            changed()
            val buf = FloatArray(1024)
            while (current(me)) {
                val n = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                if (n < 0) break   // the microphone went away (its service restarted, say)
                synchronized(lock) {
                    if (thread === me) {
                        for (i in 0 until n) ring[((written + i) and MASK).toInt()] = buf[i]
                        written += n
                    }
                }
            }
        } catch (e: Exception) {
            // busy, missing or refused: no listening, and the visualizer moves on its own
        } finally {
            val r = rec
            if (r != null) { runCatching { r.stop() }; r.release() }
            var was = false
            synchronized(lock) {
                if (thread === me) { thread = null; written = 0 }
                if (live === me) { live = null; was = true }
            }
            if (was) changed()
        }
    }

    private fun current(me: Thread) = synchronized(lock) { thread === me }

    /** The last [n] samples into [out]. Returns the sample rate, or 0 when it isn't listening (yet). */
    fun window(n: Int, out: FloatArray): Int = synchronized(lock) {
        val t = thread
        if (t == null || !t.isAlive || live !== t || written < n) return 0
        val start = written - n
        for (j in 0 until n) out[j] = ring[((start + j) and MASK).toInt()]
        RATE
    }

    private fun unprocessed(): Boolean =
        context.getSystemService(AudioManager::class.java)?.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"

    companion object {
        const val PERMISSION = Manifest.permission.RECORD_AUDIO
        const val RATE = 44100
        private const val CAP = 1 shl 15
        private const val MASK = (CAP - 1).toLong()

        fun allowed(context: Context): Boolean =
            ContextCompat.checkSelfPermission(context, PERMISSION) == PackageManager.PERMISSION_GRANTED
    }
}
