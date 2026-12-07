package dev.chirayupatel.music.ui

import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.os.Build
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.IntState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.graphics.ColorUtils
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import dev.chirayupatel.music.device.Microphone
import dev.chirayupatel.music.playback.AudioTap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cbrt
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/* ---------------------------------------------------------------- the choices
   What the full player's stage shows. The record is the default; the rest are what the room does
   with the sound: hi-fi gear (a spectrum analyser, VU meters, an oscilloscope) and light (a wash of
   the cover's colours, particles like dust in a beam). "Your own" puts a shape, a colour, a motion
   and an amount together. Saved on this device. The web app draws the same (Vis in web/app.js),
   with the same numbers, so the two look alike. */

enum class VisMode(val key: String, val label: String) {
    RECORD("record", "Record"), SPECTRUM("spectrum", "Spectrum"), METERS("meters", "Meters"), SCOPE("scope", "Oscilloscope"),
    RING("ring", "Ring"), PARTICLES("particles", "Particles"), COLOURS("colours", "Colours"), OWN("own", "Your own");

    companion object { fun of(key: String?) = entries.firstOrNull { it.key == key } ?: RECORD }
}

enum class VisShape(val key: String, val label: String, val kind: Kind) {
    BARS("bars", "Bars", Kind.BARS), LINE("line", "Line", Kind.LINE), RING("ring", "Ring", Kind.RING),
    PARTICLES("particles", "Particles", Kind.PARTICLES), METERS("meters", "Meters", Kind.METERS);

    companion object { fun of(key: String?) = entries.firstOrNull { it.key == key } ?: BARS }
}

/** What to do when the app can't hear the music (Spotify plays in its own app). */
enum class Deaf(val key: String, val label: String) {
    RECORD("record", "Show the record"), MOVE("move", "Move on their own"), MIC("mic", "Listen through the microphone");

    companion object { fun of(key: String?) = entries.firstOrNull { it.key == key } ?: MOVE }
}

/** Your own visualizer. [colour] is "cover" or a swatch's hex. */
data class OwnVis(val shape: VisShape = VisShape.BARS, val colour: String = "cover", val calm: Boolean = false, val more: Boolean = true)

/** The colours Your own offers: the cover's own, then these. */
val VisSwatches = listOf(
    "cover" to "From the cover", "#F3EFE9" to "Warm white", "#F5B94A" to "Amber", "#F27A9B" to "Rose",
    "#A98BF5" to "Violet", "#6EC3F5" to "Sky", "#6FE0B5" to "Mint", "#C7E86A" to "Lime",
)

/** What the stage draws. */
enum class Kind { RECORD, BARS, METERS, LINE, RING, PARTICLES, COLOURS }

/** What the stage shows: what it draws, from which sound, in a chosen colour (null: the cover's),
 *  calmly or not, and with more or fewer bars or particles (null: as many as suit the screen). */
data class Look(val kind: Kind, val hearing: Hearing = Hearing.NONE, val colour: Color? = null, val calm: Boolean = false, val more: Boolean? = null) {
    /** The sleeve stays on the stage (the record, and the colours behind it). */
    val sleeve: Boolean get() = kind == Kind.RECORD || kind == Kind.COLOURS
}

/**
 * Works out what the stage shows. The app hears its own player; it can't hear Spotify, which plays in
 * Spotify's app, so then it's the setting: the record, a visualizer moving on its own, or the room
 * through the microphone (if allowed). Under reduced motion, visualizers always move calmly.
 */
fun lookOf(mode: VisMode, own: OwnVis, deaf: Deaf, canHear: Boolean, micAllowed: Boolean, motion: Boolean): Look {
    if (mode == VisMode.RECORD) return Look(Kind.RECORD)
    val hearing = when {
        canHear -> Hearing.PLAYER
        deaf == Deaf.RECORD -> return Look(Kind.RECORD)
        deaf == Deaf.MIC && micAllowed -> Hearing.MICROPHONE
        else -> Hearing.NONE
    }
    return when (mode) {
        VisMode.OWN -> Look(own.shape.kind, hearing, own.colour.takeIf { it != "cover" }?.let { parseColor(it) }, own.calm || !motion, own.more)
        VisMode.SPECTRUM -> Look(Kind.BARS, hearing, calm = !motion)
        VisMode.METERS -> Look(Kind.METERS, hearing, calm = !motion)
        VisMode.SCOPE -> Look(Kind.LINE, hearing, calm = !motion)
        VisMode.RING -> Look(Kind.RING, hearing, calm = !motion)
        VisMode.PARTICLES -> Look(Kind.PARTICLES, hearing, calm = !motion)
        VisMode.COLOURS -> Look(Kind.COLOURS, hearing, calm = !motion)
        VisMode.RECORD -> Look(Kind.RECORD)
    }
}

/** How many bars a spectrum has: 40 upright, 64 on a wide screen; Your own: 24 or 64. */
fun barCount(look: Look, wide: Boolean) = when (look.more) { true -> 64; false -> 24; null -> if (wide) 64 else 40 }
/** How many bars ring the record; each band shows twice, mirrored. */
fun ringCount(look: Look) = when (look.more) { true -> 144; false -> 72; null -> 120 }
fun particleCount(look: Look, wide: Boolean) = when (look.more) { true -> 720; false -> 220; null -> if (wide) 720 else 360 }

/** The bands the sound is split into for this look. */
fun bandCount(look: Look, wide: Boolean) = when (look.kind) {
    Kind.BARS -> barCount(look, wide)
    Kind.RING -> ringCount(look) / 2
    else -> 32
}

/* ---------------------------------------------------------------- listening */

/**
 * Keeps [sound] up to date once a frame while the stage shows a visualizer, from the player (it
 * tells the player's tap to listen) or the room (the caller starts the microphone), and counts frames
 * in [tick] so only the drawing repeats.
 */
@Composable
fun ListenEachFrame(sound: Sound, tick: MutableIntState, look: Look, bands: Int, playing: Boolean, mic: Microphone?) {
    val isPlaying by rememberUpdatedState(playing)
    val fromPlayer = look.hearing == Hearing.PLAYER
    DisposableEffect(fromPlayer) {
        if (fromPlayer) AudioTap.listening = true
        onDispose { if (fromPlayer) AudioTap.listening = false }
    }
    LaunchedEffect(look, bands) {
        sound.configure(bands)
        var last = withFrameNanos { it }
        while (true) {
            withFrameNanos { now ->
                sound.update(((now - last) / 1e9f).coerceIn(0f, .1f), look.hearing, isPlaying, look.calm, mic)
                last = now
                tick.intValue++
            }
        }
    }
}

/* ---------------------------------------------------------------- the colours */

private val Ink = Color(0xFFF3EFE9)
private val Wall = Color(0xFF15120F)

/** Two colours mixed, in plain RGB as the web mixes them. */
fun mixColours(a: Color, b: Color, t: Float) = Color(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t)

/** At least this light, so it shows on the dark wall: lighter, with the same hue and as vivid. */
fun liftColour(c: Color, lightness: Float): Color {
    val hsl = FloatArray(3)
    ColorUtils.colorToHSL(c.toArgb(), hsl)
    if (hsl[2] >= lightness) return c
    hsl[2] = lightness
    return Color(ColorUtils.HSLToColor(hsl))
}

/** The colours to draw with: [accent] at the tips, [cover] at the feet, [pal] for the particles, and
 *  [tint] for the meters' faces (Your own only). */
class Tones(val accent: Color, val cover: Color, val pal: List<Color>, val tint: Color?)

/** The cover's colours, or the one chosen for Your own. [coverPalette]: the cover's own liveliest colours, if it could be read. */
fun tonesOf(album: Color, accent: Color, pick: Color?, coverPalette: List<Color>?, own: Boolean): Tones =
    if (pick != null) Tones(pick, mixColours(pick, Wall, .45f), listOf(pick, mixColours(pick, Ink, .35f), mixColours(pick, Wall, .3f)), pick)
    else {
        val cover = liftColour(album, .3f)
        Tones(accent, cover, coverPalette ?: listOf(liftColour(cover, .5f), accent, mixColours(cover, Ink, .3f)), if (own) accent else null)
    }

/** A tiny copy of the cover (for the colour wash) and its liveliest colours (for the particles; null
 *  for a grey cover, which leaves them to the album's own colours). */
class TinyCover(val image: ImageBitmap, val palette: List<Color>?)

@Composable
fun rememberTinyCover(art: String?): TinyCover? {
    val ctx = LocalContext.current
    val tiny by produceState<TinyCover?>(null, art) {
        value = null
        if (art == null) return@produceState
        val req = ImageRequest.Builder(ctx).data(art).size(32).allowHardware(false).build()   // as the light around the sleeve asks, so it loads once
        val bmp = (SingletonImageLoader.get(ctx).execute(req) as? SuccessResult)?.image?.toBitmap() ?: return@produceState
        value = TinyCover(bmp.asImageBitmap(), paletteOf(bmp))
    }
    return tiny
}

/** The three liveliest, most different colours in a few pixels of a cover (as Col.palette on the web):
 *  vivid enough (saturation over .3), not near black or white, lifted to show on the wall. */
private fun paletteOf(bmp: Bitmap): List<Color>? {
    val small = Bitmap.createScaledBitmap(bmp, 12, 12, true)
    val px = IntArray(144)
    small.getPixels(px, 0, 12, 0, 0, 12, 12)
    val hsl = FloatArray(3)
    class Found(val c: Int, val hue: Float, val score: Float)
    val found = ArrayList<Found>()
    for (c in px) {
        ColorUtils.colorToHSL(c, hsl)
        if (hsl[2] > .08f && hsl[2] < .95f && hsl[1] > .3f) found += Found(c, hsl[0], hsl[1] * (.35f + hsl[2]))
    }
    found.sortByDescending { it.score }
    val picked = ArrayList<Found>()
    for (f in found) {
        if (picked.all { hueGap(it.hue, f.hue) > 34f }) picked += f
        if (picked.size == 3) break
    }
    if (picked.isEmpty()) return null
    val pal = picked.map { liftColour(Color(it.c), .5f) }.toMutableList()
    while (pal.size < 3) pal += mixColours(pal[0], Ink, pal.size * .3f)   // fewer lively colours: lighter shades of the first
    return pal
}

private fun hueGap(a: Float, b: Float): Float { val d = abs(a - b) % 360f; return min(d, 360f - d) }

/* ---------------------------------------------------------------- the visualizers
   Everything that only changes with the size or the colours (brushes, paths, the meters' scales and
   numbers) is made once, in drawWithCache; each frame then only draws, without making anything. */

/**
 * The visualizer on the stage, filling it (particles reach a little past it, fading out). A tap
 * pauses or plays, as touching the record does. [lit]: 1 while it plays, 0 paused (read as it draws).
 */
@Composable
fun Visualizer(
    look: Look, sound: Sound, tick: IntState, tones: Tones, art: String?, recordColor: Color,
    playing: Boolean, lit: () -> Float, wide: Boolean, motion: Boolean, onTap: () -> Unit, modifier: Modifier = Modifier,
) {
    Box(modifier.pointerInput(Unit) { detectTapGestures { onTap() } }, contentAlignment = Alignment.Center) {
        when (look.kind) {
            Kind.BARS -> Bars(sound, tick, tones)
            Kind.METERS -> Meters(sound, tick, tones.tint, lit)
            Kind.LINE -> Scope(sound, tick, tones.accent, look.more)
            Kind.RING -> {
                RingBars(sound, tick, ringCount(look), tones)
                RingRecord(sound, tick, art, recordColor, playing, onTap)
            }
            Kind.PARTICLES -> Particles(sound, tick, particleCount(look, wide), tones.pal, playing, look.calm, motion, lit)
            Kind.RECORD, Kind.COLOURS -> {}
        }
    }
}

/** A soft copy of what's drawn, as its light on the wall (blurred where Android can, from 12 on). */
private fun Modifier.glowLayer(alpha: Float, blur: Dp): Modifier =
    graphicsLayer { this.alpha = alpha }.then(if (Build.VERSION.SDK_INT >= 31) Modifier.blur(blur, BlurredEdgeTreatment.Unbounded) else Modifier)

/* ---- Spectrum: light thrown up the wall in bars, low notes on the left; the cover's colour at the
   foot, the accent at the top, and a fine warm line above each where it last peaked. */

@Composable
private fun Bars(s: Sound, tick: IntState, tones: Tones) {
    val glowPath = remember { Path() }
    val path = remember { Path() }
    val radii = remember { FloatArray(8) }
    Spacer(
        Modifier.fillMaxSize().glowLayer(.35f, 10.dp).drawWithCache {
            val brush = Brush.verticalGradient(0f to tones.accent, 1f to tones.accent.copy(alpha = .85f), startY = size.height * .14f, endY = size.height * .86f)
            onDrawBehind {
                tick.intValue
                if (size.minDimension < 1f) return@onDrawBehind
                barsPath(s, glowPath, radii)
                drawPath(glowPath, brush)
            }
        },
    )
    Spacer(
        Modifier.fillMaxSize().drawWithCache {
            val brush = Brush.verticalGradient(0f to tones.accent, 1f to tones.cover.copy(alpha = .85f), startY = size.height * .14f, endY = size.height * .86f)
            onDrawBehind {
                tick.intValue
                if (size.minDimension < 1f) return@onDrawBehind
                barsPath(s, path, radii)
                drawPath(path, brush)
                val n = s.count
                val span = size.width * .92f
                val pitch = span / n
                val bw = max(1.5.dp.toPx(), pitch * .65f)
                val x0 = (size.width - span) / 2f + (pitch - bw) / 2f
                val foot = size.height * .86f
                val most = size.height * .72f
                val floor = 2.dp.toPx(); val cap = 2.dp.toPx(); val lift = 5.dp.toPx()
                for (i in 0 until n) drawRect(CapInk, Offset(x0 + i * pitch, foot - max(floor, s.peaks[i] * most) - lift), Size(bw, cap))
                drawRect(RuleInk, Offset((size.width - span) / 2f, foot + 2.dp.toPx()), Size(span, 1.dp.toPx()))
            }
        },
    )
}

private val CapInk = Ink.copy(alpha = .6f)
private val RuleInk = Ink.copy(alpha = .12f)

/** The bars as one path: square at the foot, round at the top. */
private fun DrawScope.barsPath(s: Sound, path: Path, radii: FloatArray) {
    val n = s.count
    val span = size.width * .92f
    val pitch = span / n
    val bw = max(1.5.dp.toPx(), pitch * .65f)
    val x0 = (size.width - span) / 2f + (pitch - bw) / 2f
    val foot = size.height * .86f
    val most = size.height * .72f
    val floor = 2.dp.toPx()
    path.reset()
    val p = path.asAndroidPath()
    for (i in 0 until n) {
        val x = x0 + i * pitch
        val h = max(floor, s.bands[i] * most)
        val r = min(bw / 2f, h)
        radii[0] = r; radii[1] = r; radii[2] = r; radii[3] = r
        p.addRoundRect(x, foot - h, x + bw, foot, radii, android.graphics.Path.Direction.CW)
    }
}

/* ---- Meters: a pair of backlit VU meters, left and right, like the front of an amplifier: the
   needle turns about a pivot just below the dial, 40 degrees either side of upright. */

private val Cream = Color(0xFFF6E7C1)
private val CreamEdge = Color(0xFFD9C08A)
private val MeterInk = Color(0xFF2A241C)
private val MeterRed = Color(0xFFB8322A)
private val Needle = Color(0xFF1D1A16)
private val NeedleShade = Color.Black.copy(alpha = .16f)
private val LampOn = Color(0xFFE0483A)
private val LampOff = Color(0xFF5B3B31)
private val DialRim = Color.Black.copy(alpha = .35f)
private val Dim = Color(0xFF18130E)
private val CasePaint = Paint().apply { isAntiAlias = true; color = Color(0xFF1B1714).toArgb() }

private val Ticks = floatArrayOf(-20f, -10f, -7f, -5f, -3f, -2f, -1f, 0f, 1f, 2f, 3f)
private val Labelled = floatArrayOf(-20f, -10f, -5f, -3f, 0f, 3f)

private fun arcPos(vu: Float) = (10f.pow(vu / 20f) - .1f) / (10f.pow(3f / 20f) - .1f)

/** Degrees, with 0 along +x and turning clockwise (down the screen), as the canvas measures. */
private fun meterAngle(p: Float) = -90f + (-40f + 80f * p)

/** One meter's face, worked out once for its size: where it is, its dial, its scale and numbers. */
private class Face(val at: Offset, val fw: Float, val fh: Float, density: Density, text: TextMeasurer, centre: Color, edge: Color) {
    val inset = max(with(density) { 3.dp.toPx() }, fh * .035f)
    val dial = Path().apply { addRoundRect(RoundRect(at.x + inset, at.y + inset, at.x + fw - inset, at.y + fh - inset, CornerRadius(fw * .045f))) }
    val pivot = Offset(at.x + fw / 2f, at.y + fh * 1.12f)
    val radius = fh * .86f
    val light = Brush.radialGradient(0f to centre, 1f to edge, center = Offset(pivot.x, at.y + fh * .72f), radius = fw * .72f)
    val glass = Brush.verticalGradient(0f to Color.White.copy(alpha = .16f), 1f to Color.Transparent, startY = at.y, endY = at.y + fh * .55f)
    val ticks = Ticks.map { v ->
        val p = arcPos(v)
        val major = Labelled.any { it == v }
        Triple(point(p, radius), point(p, radius + fh * (if (major) .085f else .055f)), if (major) fh * .011f else fh * .008f)
    }
    val tickColours = Ticks.map { if (it > 0f) MeterRed else MeterInk }
    val labels = Labelled.map { v ->
        val c = if (v > 0f) MeterRed else MeterInk
        val words = when { v > 0f -> "+${v.toInt()}"; v == 0f -> "0"; else -> "−${(-v).toInt()}" }
        val layout = text.measure(words, TextStyle(color = c, fontSize = with(density) { max(12.dp.toPx(), fh * .085f).toSp() }, fontWeight = FontWeight.Medium))
        val o = point(arcPos(v), radius + fh * .145f)
        layout to Offset(o.x - layout.size.width / 2f, o.y - layout.size.height / 2f)
    }
    val vu = text.measure("VU", TextStyle(color = MeterInk.copy(alpha = .82f), fontSize = with(density) { max(14.dp.toPx(), fh * .13f).toSp() }, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic))
    val vuAt = Offset(pivot.x - vu.size.width / 2f, at.y + fh * .74f - vu.size.height / 2f)
    val zero = arcPos(0f)
    val lamp = Offset(at.x + fw - fw * .085f, at.y + fh * .15f)
    val lampR = max(with(density) { 4.dp.toPx() }, fh * .035f)
    val lampGlow = Brush.radialGradient(0f to LampOn.copy(alpha = .9f), 1f to LampOn.copy(alpha = 0f), center = lamp, radius = lampR * 3.4f)

    fun point(p: Float, r: Float): Offset {
        val a = Math.toRadians(meterAngle(p).toDouble())
        return Offset(pivot.x + r * cos(a).toFloat(), pivot.y + r * sin(a).toFloat())
    }
}

@Composable
private fun Meters(s: Sound, tick: IntState, tint: Color?, lit: () -> Float) {
    val text = rememberTextMeasurer(cacheSize = 24)
    Spacer(
        Modifier.fillMaxSize().drawWithCache {
            val w = size.width; val h = size.height
            val wide = w > h
            val gap = min(w, h) * .05f
            val fw: Float; val fh: Float
            if (wide) { fw = min((w - gap) / 2f, h * .9f * 1.6f); fh = fw / 1.6f } else { fh = min((h - gap) / 2f, w * .96f / 1.6f); fw = fh * 1.6f }
            val centre = tint?.let { mixColours(Cream, it, .3f) } ?: Cream
            val edge = tint?.let { mixColours(CreamEdge, it, .3f) } ?: CreamEdge
            val faces = if (fw < 1f || fh < 1f) emptyList() else (
                if (wide) listOf(Offset(w / 2f - gap / 2f - fw, (h - fh) / 2f), Offset(w / 2f + gap / 2f, (h - fh) / 2f))
                else listOf(Offset((w - fw) / 2f, h / 2f - gap / 2f - fh), Offset((w - fw) / 2f, h / 2f + gap / 2f))
                ).map { Face(it, fw, fh, this, text, centre, edge) }
            onDrawBehind {
                tick.intValue
                val l = .6f + .4f * lit().coerceIn(0f, 1f)
                for (c in faces.indices) drawMeter(faces[c], s.needle[c], s.lamp[c] > 0f, l)
            }
        },
    )
}

private fun DrawScope.drawMeter(f: Face, needle: Float, over: Boolean, lit: Float) {
    val o = f.at
    drawIntoCanvas { canvas ->   // the case, casting its shadow on the wall
        CasePaint.setShadowLayer(f.fh * .12f, 0f, f.fh * .06f, ShadowColour)
        canvas.nativeCanvas.drawRoundRect(o.x, o.y, o.x + f.fw, o.y + f.fh, f.fw * .06f, f.fw * .06f, CasePaint)
    }
    clipPath(f.dial) {
        drawRect(f.light, o, Size(f.fw, f.fh))   // the dial, lit from behind
        val r = f.radius
        drawArc(MeterInk, meterAngle(0f), meterAngle(f.zero) - meterAngle(0f), false, Offset(f.pivot.x - r, f.pivot.y - r), Size(2 * r, 2 * r),
            style = Stroke(max(1.dp.toPx(), f.fh * .008f)))
        val rr = r + f.fh * .012f
        drawArc(MeterRed, meterAngle(f.zero), meterAngle(1f) - meterAngle(f.zero), false, Offset(f.pivot.x - rr, f.pivot.y - rr), Size(2 * rr, 2 * rr),
            style = Stroke(max(3.dp.toPx(), f.fh * .03f)))
        for (i in f.ticks.indices) { val t = f.ticks[i]; drawLine(f.tickColours[i], t.first, t.second, max(1.dp.toPx(), t.third)) }
        for (i in f.labels.indices) drawText(f.labels[i].first, topLeft = f.labels[i].second)
        drawText(f.vu, topLeft = f.vuAt)
        drawRect(f.glass, o, Size(f.fw, f.fh * .55f))   // the glass catches the light at the top
        val tip = f.point(needle, r + f.fh * .1f)
        val sh = 2.5.dp.toPx()
        drawLine(NeedleShade, Offset(f.pivot.x + sh, f.pivot.y + sh), Offset(tip.x + sh, tip.y + sh), 2.dp.toPx(), StrokeCap.Round)
        drawLine(Needle, f.pivot, tip, 1.5.dp.toPx(), StrokeCap.Round)
        if (lit < .995f) drawRect(Dim.copy(alpha = (1f - lit) * .6f), o, Size(f.fw, f.fh))   // the light dims when it stops
    }
    drawPath(f.dial, DialRim, style = Stroke(1.dp.toPx()))
    if (over) drawCircle(f.lampGlow, f.lampR * 3.4f, f.lamp)   // the overload lamp, top right
    drawCircle(if (over) LampOn else LampOff, f.lampR, f.lamp)
}

private val ShadowColour = Color.Black.copy(alpha = .6f).toArgb()

/* ---- Oscilloscope: the wave itself, a phosphor trace on a dark screen with its graticule. The
   glow adds up like light; the line itself keeps its colour; the last few frames linger. */

@Composable
private fun Scope(s: Sound, tick: IntState, colour: Color, more: Boolean?) {
    val paths = remember { Array(4) { Path() } }
    val passes = remember(more) {   // width, alpha: two glows, then the line
        when (more) { false -> floatArrayOf(5f, .1f, 2.5f, .25f, 1.2f, 1f); true -> floatArrayOf(10f, .1f, 4.5f, .25f, 2f, 1f); null -> floatArrayOf(7f, .1f, 3.5f, .25f, 1.6f, 1f) }
    }
    Spacer(
        Modifier.fillMaxSize().drawWithCache {
            val sw = size.width
            val sh = size.height * .78f
            val top = (size.height - sh) / 2f
            val corner = CornerRadius(12.dp.toPx())
            val screen = Path().apply { addRoundRect(RoundRect(0f, top, sw, top + sh, corner)) }
            val strokes = Array(3) { Stroke(passes[it * 2].dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round) }
            val shades = Array(4) { age -> Array(3) { p -> colour.copy(alpha = passes[p * 2 + 1] * .4f.pow(age)) } }
            onDrawBehind {
                tick.intValue
                if (size.minDimension < 1f) return@onDrawBehind
                val hair = 1.dp.toPx()
                drawRoundRect(ScreenFill, Offset(0f, top), Size(sw, sh), corner)
                drawRoundRect(RuleInk, Offset(hair / 2f, top + hair / 2f), Size(sw - hair, sh - hair), corner, style = Stroke(hair))
                val gx = sw * .03f; val gw = sw * .94f; val gy = top + sh * .06f; val gh = sh * .88f
                for (i in 0..10) { val x = gx + gw * i / 10f; drawLine(GridInk, Offset(x, gy), Offset(x, gy + gh), hair) }
                for (j in 0..8) { val y = gy + gh * j / 8f; drawLine(GridInk, Offset(gx, y), Offset(gx + gw, y), hair) }
                val cx = gx + gw / 2f; val cy = gy + gh / 2f; val t = 3.dp.toPx()
                drawLine(CentreInk, Offset(cx, gy), Offset(cx, gy + gh), hair)
                drawLine(CentreInk, Offset(gx, cy), Offset(gx + gw, cy), hair)
                for (i in 0..50) { val x = gx + gw * i / 50f; drawLine(CentreInk, Offset(x, cy - t), Offset(x, cy + t), hair) }
                for (j in 0..40) { val y = gy + gh * j / 40f; drawLine(CentreInk, Offset(cx - t, y), Offset(cx + t, y), hair) }
                val mid = top + sh / 2f
                val amp = sh * .42f
                val x0 = sw * .03f; val span = sw * .94f
                clipPath(screen) {
                    for (age in 3 downTo 0) {   // oldest first: the afterglow, each frame back at 40%
                        val wv = s.trace(age)
                        val path = paths[age]
                        path.reset()
                        val n = wv.size
                        for (k in 0 until n) {
                            val x = x0 + span * k / (n - 1f)
                            val y = mid - wv[k].coerceIn(-1.15f, 1.15f) * amp
                            if (k == 0) path.moveTo(x, y) else path.lineTo(x, y)
                        }
                        for (p in 0..2) drawPath(path, shades[age][p], style = strokes[p], blendMode = if (p < 2) BlendMode.Plus else BlendMode.SrcOver)
                    }
                }
            }
        },
    )
}

private val ScreenFill = Color.Black.copy(alpha = .28f)
private val GridInk = Ink.copy(alpha = .06f)
private val CentreInk = Ink.copy(alpha = .1f)

/* ---- Ring: the record turning, and the sound standing out from its edge, the same either side,
   low notes at the top and high at the bottom. The bars stay put; the record turns inside them. */

@Composable
private fun RingBars(s: Sound, tick: IntState, count: Int, tones: Tones) {
    Spacer(
        Modifier.fillMaxSize().glowLayer(.4f, 8.dp).drawWithCache {
            val brush = ringBrush(size, tones.accent, tones.accent)
            onDrawBehind { tick.intValue; drawRing(s, count, brush) }
        },
    )
    Spacer(
        Modifier.fillMaxSize().drawWithCache {
            val brush = ringBrush(size, tones.cover.copy(alpha = .9f), tones.accent)
            onDrawBehind { tick.intValue; drawRing(s, count, brush) }
        },
    )
}

private fun ringBrush(size: Size, base: Color, tip: Color): Brush {
    val sz = max(1f, size.minDimension)
    val r0 = sz * .58f / 2f + sz * .02f
    val len = sz * .17f
    return Brush.radialGradient(0f to base, r0 / (r0 + len) to base, 1f to tip, center = Offset(size.width / 2f, size.height / 2f), radius = r0 + len)
}

private fun DrawScope.drawRing(s: Sound, count: Int, brush: Brush) {
    val sz = size.minDimension
    if (sz < 1f) return
    val c = center
    val r0 = sz * .58f / 2f + sz * .02f
    val len = sz * .17f
    val half = count / 2
    val width = (2f * PI.toFloat() * r0) / count * .55f
    val floor = 2.dp.toPx()
    for (i in 0 until half) {
        val l = max(floor, s.bands[min(i, s.count - 1)] * len)
        val a = (i + .5f) / half * PI.toFloat()
        var side = -1
        while (side <= 1) {
            val ang = -PI.toFloat() / 2f + side * a
            val dx = cos(ang); val dy = sin(ang)
            drawLine(brush, Offset(c.x + dx * r0, c.y + dy * r0), Offset(c.x + dx * (r0 + l), c.y + dy * (r0 + l)), width, StrokeCap.Round)
            side += 2
        }
    }
}

/** Ring: the record in the middle, breathing a little with the bass. */
@Composable
private fun RingRecord(sound: Sound, tick: IntState, art: String?, color: Color, playing: Boolean, onTap: () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val d: Dp = min(maxWidth.value, maxHeight.value).dp * .58f
        Vinyl(
            art, color, spinning = playing, onTap = onTap,
            modifier = Modifier.size(d).graphicsLayer { tick.intValue; val k = 1f + .02f * sound.bass; scaleX = k; scaleY = k },
        )
    }
}

/* ---- Particles: a cloud of light turning about a slowly wandering axis, the inner ones quicker;
   the bass swells it and a beat throws it outward, then it gathers again. After iTunes' old
   Magnetosphere, in the cover's colours. Each mote leaves a short trail that fades as it goes. */

@Composable
private fun Particles(s: Sound, tick: IntState, n: Int, pal: List<Color>, playing: Boolean, calm: Boolean, motion: Boolean, lit: () -> Float) {
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val stage = min(maxWidth.value, maxHeight.value)
        val reach = (stage * .24f).dp   // a little past the stage, so they never meet an edge
        val cloud = remember(n) { Cloud(n) }
        val tones = remember(pal) { intArrayOf(pal[0].toArgb(), pal[1].toArgb(), pal[2].toArgb(), Ink.toArgb()) }
        Spacer(
            Modifier.requiredSize(maxWidth + reach, maxHeight + reach).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithCache {
                val fade = Brush.radialGradient(0f to Color.Black, .62f to Color.Black, 1f to Color.Transparent, center = Offset(size.width / 2f, size.height / 2f), radius = max(1f, size.minDimension / 2f))
                onDrawBehind {
                    tick.intValue
                    if (size.minDimension < 1f) return@onDrawBehind
                    cloud.step(s, playing, calm, motion, stage.dp.toPx(), center)
                    cloud.draw(this, tones, .6f + .4f * lit().coerceIn(0f, 1f))   // paused, they dim to 60%
                    drawRect(fade, blendMode = BlendMode.DstIn)   // fading out toward the edges
                }
            },
        )
    }
}

private class Cloud(val n: Int) {
    private val ux = FloatArray(n); private val uy = FloatArray(n); private val uz = FloatArray(n)
    private val r = FloatArray(n)
    private val ph = FloatArray(n)
    private val tone = IntArray(n)
    private val off = FloatArray(n)
    private val vel = FloatArray(n)
    // where each mote is now, and where it was every other frame before: x, y, and how near (0 to 2)
    private val nx = FloatArray(n); private val ny = FloatArray(n); private val nd = IntArray(n)
    private val hx = Array(H) { FloatArray(n) }
    private val hy = Array(H) { FloatArray(n) }
    private var head = 0
    private var filled = 0
    private var frame = 0
    private var placed = false
    private var spin = 0f
    private var lastT = -1f
    private val points = Array(12) { FloatArray(n * 2) }
    private val lines = Array(12) { FloatArray(n * 4) }
    private val fill = IntArray(12)
    private val paint = Paint().apply { isAntiAlias = true; strokeCap = Paint.Cap.ROUND; xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD) }

    init {
        fun rnd(i: Int, k: Int): Float { val v = sin((i + 1) * 91.3458 + k * 47.123) * 24634.6345; return (v - floor(v)).toFloat() }
        for (i in 0 until n) {
            val z = rnd(i, 1) * 2f - 1f
            val a = rnd(i, 2) * PI.toFloat() * 2f
            val q = sqrt(1f - z * z)
            ux[i] = q * cos(a); uy[i] = z; uz[i] = q * sin(a)
            r[i] = .15f + .85f * cbrt(rnd(i, 3))   // evenly through a ball: more further out, a few near the middle
            ph[i] = rnd(i, 4) * PI.toFloat() * 2f
            tone[i] = if (rnd(i, 5) < .08f) 3 else floor(rnd(i, 6) * 3f).toInt()
        }
    }

    fun step(s: Sound, playing: Boolean, calm: Boolean, motion: Boolean, stage: Float, c: Offset) {
        if (stage < 1f) return
        val t = s.time
        val dt = if (lastT < 0f) 0f else (t - lastT).coerceIn(0f, .1f)
        lastT = t
        val home = stage * .38f
        spin += dt * (if (playing) .3f + .9f * s.mids else .03f) * (if (calm) .6f else 1f) * (if (motion) 1f else .5f)
        if (s.beat && motion) for (i in 0 until n) vel[i] += home * (.5f + (i * 7919 % 97) / 97f) * .9f
        var ax = sin(t * .07f) * .45f; var ay = 1f; var az = cos(t * .053f) * .35f   // the axis wanders slowly
        val al = sqrt(ax * ax + ay * ay + az * az); ax /= al; ay /= al; az /= al
        val breathe = 1f + .25f * s.bass
        val d = home * 3.2f
        val lim = stage * .5f
        // every other frame, where they were goes into the trail
        if (placed && frame % 2 == 0) {
            head = (head + 1) % H
            nx.copyInto(hx[head]); ny.copyInto(hy[head])
            if (filled < H) filled++
        }
        frame++
        for (i in 0 until n) {
            vel[i] += (-34f * off[i] - 9f * vel[i]) * dt   // a spring brings it home after a beat
            off[i] += vel[i] * dt
            val ang = spin * (.7f + .9f * (1f - r[i])) + ph[i]
            val co = cos(ang); val si = sin(ang)
            val dot = ax * ux[i] + ay * uy[i] + az * uz[i]   // turned about the axis (Rodrigues)
            val rx = ux[i] * co + (ay * uz[i] - az * uy[i]) * si + ax * dot * (1f - co)
            val ry = uy[i] * co + (az * ux[i] - ax * uz[i]) * si + ay * dot * (1f - co)
            val rz = uz[i] * co + (ax * uy[i] - ay * ux[i]) * si + az * dot * (1f - co)
            val rad = min(lim, r[i] * home * breathe + off[i])
            val pz = rz * rad
            val f = d / max(1f, d - pz)
            nx[i] = c.x + rx * rad * f
            ny[i] = c.y + ry * rad * f
            nd[i] = min(2, floor(((pz / home + 1f) / 2f).coerceIn(0f, 1f) * 3f).toInt())
        }
        placed = true
    }

    /** The trail first, a segment from each kept place to the next, fading with age; then the motes. */
    fun draw(scope: DrawScope, tones: IntArray, dim: Float) {
        val dp = scope.density
        scope.drawIntoCanvas { canvas ->
            val nc = canvas.nativeCanvas
            for (k in filled - 1 downTo 0) {
                val older = (head - k + H) % H
                val newerX = if (k == 0) nx else hx[(older + 1) % H]
                val newerY = if (k == 0) ny else hy[(older + 1) % H]
                val ox = hx[older]; val oy = hy[older]
                fill.fill(0)
                for (i in 0 until n) {
                    val b = tone[i] * 3 + nd[i]
                    val a = lines[b]; val j = fill[b]
                    a[j] = ox[i]; a[j + 1] = oy[i]; a[j + 2] = newerX[i]; a[j + 3] = newerY[i]
                    fill[b] = j + 4
                }
                draw(nc, tones, dim * .82f.pow(2 * k + 1), dp, lines = true)
            }
            fill.fill(0)
            for (i in 0 until n) {
                val b = tone[i] * 3 + nd[i]
                val a = points[b]; val j = fill[b]
                a[j] = nx[i]; a[j + 1] = ny[i]
                fill[b] = j + 2
            }
            draw(nc, tones, dim, dp, lines = false)
        }
    }

    private fun draw(nc: android.graphics.Canvas, tones: IntArray, fade: Float, dp: Float, lines: Boolean) {
        for (b in 0 until 12) {
            if (fill[b] == 0) continue
            val near = (b % 3 + .5f) / 3f
            paint.color = tones[b / 3]
            paint.alpha = (255 * (.35f + .6f * near) * fade).toInt().coerceIn(0, 255)
            paint.strokeWidth = 2f * (.7f + 1.5f * near) * dp   // nearer ones larger and brighter
            if (lines) nc.drawLines(this.lines[b], 0, fill[b], paint) else nc.drawPoints(points[b], 0, fill[b], paint)
        }
    }

    private companion object { const val H = 6 }   // kept every other frame: a trail about twelve frames long
}

/* ---- Colours: the cover's own colours flowing slowly around the sleeve, brighter with the bass
   (after Apple Music's moving artwork): four soft copies of the cover, each turning on its own and
   wandering, so the whole cover's colours pass by. They're painted small (96 px), softened there, and
   stretched over the light around the sleeve, which keeps it smooth and cheap. The sleeve hangs in
   front. */

@Composable
fun Wash(tiny: TinyCover?, sound: Sound, tick: IntState, playing: Boolean, lit: () -> Float, motion: Boolean, modifier: Modifier) {
    val layer = remember { WashLayer() }
    Spacer(
        modifier.drawBehind {
            tick.intValue
            val img = tiny?.image ?: return@drawBehind
            if (size.minDimension < 1f) return@drawBehind
            layer.paint(img, sound, playing, motion)
            drawImage(
                layer.image, IntOffset.Zero, IntSize(WashLayer.S, WashLayer.S), IntOffset.Zero, IntSize(size.width.toInt(), size.height.toInt()),
                alpha = lit().coerceIn(0f, 1f), filterQuality = FilterQuality.Low,
            )
        },
    )
}

private class WashLayer {
    private val bitmap: Bitmap = Bitmap.createBitmap(S, S, Bitmap.Config.ARGB_8888)
    val image: ImageBitmap = bitmap.asImageBitmap()
    private val canvas = androidx.compose.ui.graphics.Canvas(image)
    private val scope = CanvasDrawScope()
    private val px = IntArray(S * S)
    private val a = FloatArray(S * S); private val rc = FloatArray(S * S); private val gc = FloatArray(S * S); private val bc = FloatArray(S * S)
    private val tmp = FloatArray(S * S)
    private val channels = arrayOf(a, rc, gc, bc)
    private val unit = Density(1f)
    // keep the middle, fade toward the edges, as the light around the sleeve does
    private val mask = FloatArray(S * S) { i ->
        val x = i % S + .5f - S / 2f; val y = i / S + .5f - S / 2f
        val d = sqrt(x * x + y * y) / (S / 2f)
        when { d <= .2f -> 1f; d <= .58f -> 1f - .5f * (d - .2f) / .38f; d <= 1f -> .5f * (1f - (d - .58f) / .42f); else -> 0f }
    }
    private val filters = arrayOfNulls<ColorFilter>(33)
    private val angle = floatArrayOf(0f, 90f, 200f, 300f)
    private var t = 0f
    private var lastT = -1f

    fun paint(cover: ImageBitmap, s: Sound, playing: Boolean, motion: Boolean) {
        val now = s.time
        val dt = if (lastT < 0f) 0f else (now - lastT).coerceIn(0f, .1f)
        lastT = now
        val sp = (if (playing) 1f else .2f) * (1f + 1.5f * s.energy) * (if (motion) 1f else 1f / 3f)
        t += dt * sp
        val level = (s.bass.coerceIn(0f, 1f) * 32f).toInt()
        val filter = filters[level] ?: ColorFilter.colorMatrix(ColorMatrix().apply {
            setToSaturation(1.7f)
            val k = .85f * (1f + .12f * level / 32f)
            timesAssign(ColorMatrix().apply { setToScale(k, k, k, 1f) })
        }).also { filters[level] = it }
        bitmap.eraseColor(0)
        scope.draw(unit, LayoutDirection.Ltr, canvas, Size(S.toFloat(), S.toFloat())) {
            for (i in 0 until 4) {
                angle[i] += WashTurns[i] * 360f * dt * sp
                val sz = S * WashSizes[i] * (1f + .04f * s.bass)
                val cx = S / 2f + S * .18f * sin(t * (.31f + .07f * i) + i * 1.7f)
                val cy = S / 2f + S * .14f * cos(t * (.23f + .05f * i) + i * 2.3f)
                rotate(angle[i] % 360f, Offset(cx, cy)) {
                    drawImage(
                        cover, IntOffset.Zero, IntSize(cover.width, cover.height),
                        IntOffset((cx - sz / 2f).toInt(), (cy - sz / 2f).toInt()), IntSize(sz.toInt(), sz.toInt()),
                        alpha = WashAlpha[i], colorFilter = filter, blendMode = if (i == 0) BlendMode.SrcOver else BlendMode.Screen,
                        filterQuality = FilterQuality.Low,
                    )
                }
            }
        }
        soften()
    }

    /** About the web's blur (9% of the light's size), as three passes of a box blur, on colours weighted
     *  by how opaque they are, so the transparent edges don't darken; then the fade at the edges. */
    private fun soften() {
        bitmap.getPixels(px, 0, S, 0, 0, S, S)
        for (i in px.indices) {
            val c = px[i]
            val al = (c ushr 24) / 255f
            a[i] = al; rc[i] = ((c shr 16) and 255) * al; gc[i] = ((c shr 8) and 255) * al; bc[i] = (c and 255) * al
        }
        for (ch in channels) repeat(3) { box(ch, horizontal = true); box(ch, horizontal = false) }
        for (i in px.indices) {
            val al = a[i]
            if (al <= .002f) { px[i] = 0; continue }
            val m = mask[i]
            px[i] = ((al * m * 255f).toInt().coerceIn(0, 255) shl 24) or
                ((rc[i] / al).toInt().coerceIn(0, 255) shl 16) or ((gc[i] / al).toInt().coerceIn(0, 255) shl 8) or (bc[i] / al).toInt().coerceIn(0, 255)
        }
        bitmap.setPixels(px, 0, S, 0, 0, S, S)
    }

    private fun box(ch: FloatArray, horizontal: Boolean) {
        val w = 2 * R + 1
        for (line in 0 until S) {
            var sum = 0f
            for (k in -R..R) sum += ch[index(line, k.coerceIn(0, S - 1), horizontal)]
            for (x in 0 until S) {
                tmp[x] = sum / w
                sum += ch[index(line, min(S - 1, x + R + 1), horizontal)] - ch[index(line, max(0, x - R), horizontal)]
            }
            for (x in 0 until S) ch[index(line, x, horizontal)] = tmp[x]
        }
    }

    private fun index(line: Int, x: Int, horizontal: Boolean) = if (horizontal) line * S + x else x * S + line

    companion object {
        const val S = 96
        const val R = 8   // three passes of a 17-pixel box: about 9% of the size, as the web blurs it
    }
}

private val WashTurns = floatArrayOf(1f / 40f, -1f / 55f, 1f / 70f, -1f / 90f)
private val WashSizes = floatArrayOf(1.05f, .9f, 1.2f, .8f)
private val WashAlpha = floatArrayOf(1f, .55f, .45f, .4f)
