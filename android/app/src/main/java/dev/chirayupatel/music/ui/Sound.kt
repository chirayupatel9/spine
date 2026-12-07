package dev.chirayupatel.music.ui

import dev.chirayupatel.music.device.Microphone
import dev.chirayupatel.music.playback.AudioTap
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** Where a visualizer's sound comes from. */
enum class Hearing {
    /** This app's own player, through [AudioTap]. */
    PLAYER,
    /** The room, through the microphone (Spotify, when you've chosen it). */
    MICROPHONE,
    /** Nothing to hear (Spotify): the visualizer moves on its own, gently, and never fakes a beat. */
    NONE,
}

/**
 * The sound, measured once a frame from the last 2048 samples, as the web app measures it (Sig in
 * web/app.js), so the two look and move alike: the level in each of [count] bands from 40 Hz to
 * 16 kHz (evenly spaced on a log scale, the way pitch is heard), with a meter's ballistics and a
 * peak that holds and then falls; the waveform, ranged like a scope; each side's loudness as a VU
 * needle; and the bass, the middle and everything together, with a beat when the bass jumps.
 * Levels run from 0 to 1. Paused, everything settles: bars fall, needles rest, the trace goes flat.
 */
class Sound {
    var count = 32; private set
    /** Band levels, with the ballistics. */
    var bands = FloatArray(count); private set
    var peaks = FloatArray(count); private set
    private var hold = FloatArray(count)
    private var target = FloatArray(count)
    private var centres = FloatArray(count)
    private var edges = FloatArray(count + 1)

    /** The trace as drawn, and its last few frames (newest first, see [trace]) for a scope's afterglow. */
    private val wave = FloatArray(WAVE)
    private val raw = FloatArray(WAVE)
    private val traces = Array(TRACES) { FloatArray(WAVE) }
    private var traceHead = 0

    /** Needle positions along the meters' arcs: 0 at -20 VU, 1 at +3 VU, a little past either end at the stops. */
    val needle = floatArrayOf(STOP, STOP)
    private val needleV = floatArrayOf(0f, 0f)
    /** Seconds each overload lamp stays lit. */
    val lamp = floatArrayOf(0f, 0f)
    private var ref = -18f
    private var refSet = false

    var bass = 0f; private set
    var mids = 0f; private set
    var energy = 0f; private set
    var beat = false; private set
    /** Seconds of running. */
    var time = 0f; private set

    private var bassAvg = 0f
    private var lastBeat = -9f
    private var agcE = .05f   // the microphone's slow peaks: of the bands, the trace, the loudness
    private var agcW = .05f
    private var agcR = .01f
    private var rmsL = 0f
    private var rmsR = 0f

    private val l = FloatArray(N)
    private val r = FloatArray(N)
    private val re = FloatArray(N)
    private val im = FloatArray(N)
    private val mag = FloatArray(N / 2 + 1)
    private val fft = Fft(N)
    private val hann = FloatArray(N) { (.5 - .5 * cos(2 * PI * it / (N - 1))).toFloat() }

    // moving on its own: two slow swells in each band
    private var f1 = FloatArray(0)
    private var f2 = FloatArray(0)
    private var p1 = FloatArray(0)
    private var p2 = FloatArray(0)

    init { configure(count) }

    /** How many bands to measure (the bars, or half the ring, there are to fill). */
    fun configure(bandCount: Int) {
        if (bandCount == count && f1.size == bandCount) return
        count = bandCount
        bands = FloatArray(count); peaks = FloatArray(count); hold = FloatArray(count); target = FloatArray(count)
        edges = FloatArray(count + 1) { (40.0 * exp(ln(400.0) * it / count)).toFloat() }
        centres = FloatArray(count) { (40.0 * exp(ln(400.0) * (it + .5) / count)).toFloat() }
        val rnd = Random(count)
        f1 = FloatArray(count) { .15f + .45f * rnd.nextFloat() }
        f2 = FloatArray(count) { .15f + .45f * rnd.nextFloat() }
        p1 = FloatArray(count) { (2 * PI * rnd.nextFloat()).toFloat() }
        p2 = FloatArray(count) { (2 * PI * rnd.nextFloat()).toFloat() }
    }

    /** The trace `age` frames back (0: this frame). */
    fun trace(age: Int): FloatArray = traces[(traceHead + age) % TRACES]

    fun update(dt: Float, hearing: Hearing, playing: Boolean, calm: Boolean, mic: Microphone?) {
        time += dt
        var rl: Float
        var rr: Float
        val rate = when (hearing) {
            Hearing.PLAYER -> AudioTap.window(N, l, r)
            Hearing.MICROPHONE -> (mic?.window(N, l) ?: 0).also { if (it > 0) l.copyInto(r) }
            Hearing.NONE -> 0
        }
        if (rate > 0) {
            analyse(rate)
            rl = rmsL; rr = rmsR
            if (hearing == Hearing.MICROPHONE) {   // a room is quieter than a recording: follow its loudest
                var e = 0f
                for (i in 0 until count) e += target[i]
                e /= count
                val keep = exp(-dt / 4f)
                agcE = maxOf(.05f, e, agcE * keep)
                val g = .85f / agcE
                for (i in 0 until count) target[i] = min(1f, target[i] * g)
                agcR = maxOf(.003f, rl, rr, agcR * keep)
                rl *= .25f / agcR; rr *= .25f / agcR
            }
        } else {
            // nothing to hear (Spotify), or nothing yet: on its own, slow and smooth, never a beat
            invent()
            rl = 10f.pow((synthVu(0) - 18f - 3f) / 20f)
            rr = 10f.pow((synthVu(1) - 18f - 3f) / 20f)
        }
        // the trace is ranged to the sound, as you would set a scope: to its loudness over the last half
        // second, so quiet and loud passages both fill the screen and only the sharpest peaks reach its edge
        var sq = 0f
        for (k in 0 until WAVE) sq += raw[k] * raw[k]
        agcW += (sqrt(sq / WAVE) - agcW) * (1f - exp(-dt / .5f))
        val gw = min(8f, .3f / max(.005f, agcW))
        for (k in 0 until WAVE) raw[k] *= gw
        if (!playing) { target.fill(0f); raw.fill(0f); rl = 0f; rr = 0f }

        // the bands: up fast, down slower, like a meter; a cap holds each band's peak a moment
        val ka = 1f - exp(-dt / (if (calm) .08f else .025f))
        val kr = 1f - exp(-dt / (if (calm) .32f else .12f))
        var low = 0f; var nb = 0; var mid = 0f; var nm = 0; var all = 0f
        for (i in 0 until count) {
            val g = target[i]
            val v = bands[i] + (g - bands[i]) * (if (g > bands[i]) ka else kr)
            bands[i] = v
            if (v >= peaks[i]) { peaks[i] = v; hold[i] = .4f }
            else { hold[i] -= dt; if (hold[i] <= 0f) peaks[i] = max(v, peaks[i] - 1.2f * dt) }
            all += v
            if (centres[i] < 150f) { low += v; nb++ } else if (centres[i] in 250f..4000f) { mid += v; nm++ }
        }
        bass = if (nb > 0) low / nb else 0f
        mids = if (nm > 0) mid / nm else 0f
        energy = all / count

        // the trace: as it is while it plays, settling flat when it stops; its last frames linger
        val kw = if (playing) 1f else 1f - exp(-dt / .12f)
        for (k in 0 until WAVE) wave[k] += (raw[k] - wave[k]) * kw
        traceHead = (traceHead + TRACES - 1) % TRACES
        wave.copyInto(traces[traceHead])

        // a beat: the bass jumps well above where it's been for the last second (never when inventing)
        bassAvg += (bass - bassAvg) * (1f - exp(-dt))
        beat = rate > 0 && playing && bass > .3f && bass - bassAvg > .12f && time - lastBeat > .25f
        if (beat) lastBeat = time

        // The meters are calibrated to the music, as you'd turn a meter's calibration knob: over a few
        // seconds its loudness settles at -3 VU, so a quiet 1970s record and a loud new master both move
        // the needles rather than one pinning them (0 VU between -30 and -3 dBFS; set by the first sound).
        val loud = max(rl, rr)
        if (loud > 1e-4f) {
            val want = (20f * log10(loud) + 3f + 3f).coerceIn(-30f, -3f)
            ref = if (refSet) ref + (want - ref) * (1f - exp(-dt / 3f)) else want
            refSet = true
        }
        for (c in 0..1) {
            val rms = if (c == 0) rl else rr
            val vu = if (rms > 1e-6f) 20f * log10(rms) + 3f - ref else -60f   // the sine-calibrated level against 0 VU
            val p = ((10f.pow(vu / 20f) - .1f) / (10f.pow(3f / 20f) - .1f)).coerceIn(STOP, 1.03f)
            // the needle: a damped spring that gets there in about 300 ms, overshooting by about 2%
            var x = needle[c]; var v = needleV[c]
            var left = dt
            while (left > 0f) {
                val h = min(left, 1f / 240f)
                v += (279f * (p - x) - 26f * v) * h   // omega 16.7 rad/s, zeta .78
                x += v * h
                left -= h
            }
            needle[c] = x; needleV[c] = v
            lamp[c] = if (vu > 3f) .6f else max(0f, lamp[c] - dt)   // past the end of the scale: a peak, not every loud bar
        }
    }

    private fun analyse(rate: Int) {
        if (rate <= 0) return
        var sl = 0f; var sr = 0f
        for (i in 0 until N) { sl += l[i] * l[i]; sr += r[i] * r[i] }
        rmsL = sqrt(sl / N); rmsR = sqrt(sr / N)

        // the trace: about 21 ms of the sound (1024 samples at 48 kHz), from where it next rises through
        // zero, so a steady tone holds still
        var at = 0
        for (k in 1 until N / 2) if (mono(k - 1) < 0f && mono(k) >= 0f) { at = k; break }
        val step = rate * 2f / 48000f
        for (k in 0 until WAVE) {
            val x = at + k * step
            val i = min(x.toInt(), N - 2)
            val fr = x - i
            raw[k] = mono(i) * (1f - fr) + mono(i + 1) * fr
        }

        // the bands, from the spectrum of both sides together, in the web analyser's decibels
        for (i in 0 until N) { re[i] = mono(i) * hann[i]; im[i] = 0f }
        fft.transform(re, im)
        val norm = 4f / N   // a full-scale sine reads 1
        for (k in 0..N / 2) mag[k] = sqrt(re[k] * re[k] + im[k] * im[k]) * norm
        val hz = rate.toFloat() / N
        for (b in 0 until count) {
            val a = max(1, ceil(edges[b] / hz).toInt())
            val e = min(N / 2, floor(edges[b + 1] / hz).toInt())
            var db = if (e >= a) {
                var m = 0f
                for (k in a..e) m = max(m, mag[k])
                dbOf(m)
            } else {   // narrower than a bin (the low bass): read between the two nearest
                val x = centres[b] / hz
                val k = min(N / 2 - 1, x.toInt())
                val lo = dbOf(mag[k]); val hi = dbOf(mag[k + 1])
                lo + (hi - lo) * (x - k)
            }
            if (centres[b] >= rate / 2f) db = -200f
            db += 3f * log2(centres[b] / 1000f)   // music has less in the highs: lift them a little
            target[b] = ((db + 85f) / 60f).coerceIn(0f, 1f)
        }
    }

    /** Spotify, with nothing to hear: two slow swells in each band, tilted toward the bass, a slow
     *  breath over all of it, and a gently wandering trace. No beats: we don't know the tempo. */
    private fun invent() {
        val t = time
        val tau = 2f * PI.toFloat()
        val swell = .85f + .15f * sin(t * tau / 9f)
        var e = 0f
        for (i in 0 until count) {
            val wob = .5f + .25f * sin(tau * f1[i] * t + p1[i]) + .25f * sin(tau * f2[i] * t + p2[i])
            target[i] = (.75f - .35f * i / max(1, count - 1)) * (.45f + .55f * wob) * swell
            e += target[i]
        }
        e /= count
        for (k in 0 until WAVE) {
            val u = k / (WAVE - 1f)
            raw[k] = .35f * e * (.6f * sin(tau * 2f * u + t * .7f) + .3f * sin(tau * 3.1f * u - t * 1.1f) + .2f * sin(tau * 5.3f * u + t * 1.9f))
        }
    }

    private fun synthVu(c: Int) = -2.5f + 1.2f * sin(time * 1.4f + c * 1.7f) + .6f * sin(time * 3.3f + c)

    private fun mono(i: Int) = (l[i] + r[i]) * .5f

    private companion object {
        const val N = 2048
        const val WAVE = 512
        const val TRACES = 4
        const val STOP = -.03f

        /** In the decibels a web browser's analyser gives (a Blackman window, scaled by 1/N): a
         *  full-scale sine reads about -13.6 dB there. */
        fun dbOf(m: Float) = if (m > 1e-10f) 20f * log10(m) - 13.56f else -200f
    }
}

/** A plain radix-2 FFT, in place, for the visualizers. */
class Fft(private val n: Int) {
    private val cosT = FloatArray(n / 2) { cos(2 * PI * it / n).toFloat() }
    private val sinT = FloatArray(n / 2) { sin(2 * PI * it / n).toFloat() }
    private val rev = IntArray(n).also { r ->
        val bits = Integer.numberOfTrailingZeros(n)
        for (i in 0 until n) r[i] = Integer.reverse(i) ushr (32 - bits)
    }

    fun transform(re: FloatArray, im: FloatArray) {
        for (i in 0 until n) {
            val j = rev[i]
            if (j > i) {
                val tr = re[i]; re[i] = re[j]; re[j] = tr
                val ti = im[i]; im[i] = im[j]; im[j] = ti
            }
        }
        var size = 2
        while (size <= n) {
            val half = size / 2
            val step = n / size
            var start = 0
            while (start < n) {
                var k = 0
                for (j in start until start + half) {
                    val o = j + half
                    val c = cosT[k]; val s = sinT[k]
                    val tr = re[o] * c + im[o] * s
                    val ti = im[o] * c - re[o] * s
                    re[o] = re[j] - tr; im[o] = im[j] - ti
                    re[j] += tr; im[j] += ti
                    k += step
                }
                start += size
            }
            size *= 2
        }
    }
}
