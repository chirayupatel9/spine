package dev.chirayupatel.music.ui

import android.os.Build
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.graphics.ColorUtils
import androidx.media3.common.Player
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sin

private val HeaderHeight = 56.dp
private val BackdropSize = 160.dp   // the blurred cover is drawn this big, then scaled up past the screen's edges

/**
 * The full-screen player. It rises from the player bar (tap it, or swipe it up) and goes back down
 * with the chevron, Back, or a swipe down from the top.
 *
 * Behind everything, the cover is blurred into a wash of its own colours, which drifts slowly while
 * the music plays. In front, centred on the screen: the cover with its record, the title, the
 * controls, and where it's playing (tap it to choose a speaker). Upright, they stand on one centre
 * line, the record rising out of the top of the sleeve; on a wide screen (a tablet, or a phone on its
 * side) the record slides out to the right and the controls stand beside it. The cover sits full size
 * while the music plays and settles back a little when it pauses, so you can see which it is from
 * across the room. What lights up (shuffle, repeat, another speaker) takes the cover's colour.
 */
@Composable
fun NowPlaying(vm: AppViewModel) {
    BackHandler(vm.showPlayer) { vm.showPlayer = false }
    AnimatedVisibility(
        visible = vm.showPlayer && vm.nowTitle.isNotEmpty(),
        enter = slideInVertically(tween(460, easing = OpenEasing)) { it },
        exit = slideOutVertically(tween(280, easing = OutEasing)) { it },
    ) { NowPlayingScreen(vm) }
}

@Composable
private fun NowPlayingScreen(vm: AppViewModel) {
    val album = vm.albums.firstOrNull { it.id == vm.nowAlbumId }
    val color = parseColor(album?.color, Color(0xFF2A2622))
    val tint by animateColorAsState(color, tween(700), label = "tint")
    val accent by animateColorAsState(accentOf(color), tween(700), label = "accent")
    val density = LocalDensity.current
    val scroll = rememberScrollState()
    var pull by remember { mutableFloatStateOf(0f) }   // how far it has been pulled down
    val closeAt = with(density) { 140.dp.toPx() }
    val flick = with(density) { .11.dp.toPx() }   // per millisecond, over the whole pull: a quick flick is enough
    var pullStart by remember { mutableLongStateOf(0L) }
    // Pulling down from the top moves the whole screen; let go far or fast enough and it closes.
    val connection = remember {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                if (pull > 0f && available.y < 0f) { val used = max(available.y, -pull); pull += used; return Offset(0f, used) }
                return Offset.Zero
            }
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (available.y > 0f && source == NestedScrollSource.UserInput) {
                    if (pull == 0f) pullStart = SystemClock.uptimeMillis()
                    pull += available.y
                    return Offset(0f, available.y)
                }
                return Offset.Zero
            }
            override suspend fun onPreFling(available: Velocity): Velocity {
                if (pull <= 0f) return Velocity.Zero
                val speed = pull / max(1L, SystemClock.uptimeMillis() - pullStart)
                if (pull > closeAt || (available.y > 0f && speed > flick)) vm.showPlayer = false
                else animate(pull, 0f, animationSpec = spring(dampingRatio = .85f, stiffness = 600f)) { v, _ -> pull = v }
                return available
            }
        }
    }
    // Things arrive a beat after the screen does: the cover first, then the words and the controls.
    var arrived by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { arrived = true }

    BoxWithConstraints(
        Modifier.fillMaxSize()
            .graphicsLayer { translationY = pull }
            .background(Palette.Bg)
            .pointerInput(Unit) { detectTapGestures { } }   // nothing falls through to the shelf beneath
            .nestedScroll(connection),
    ) {
        Backdrop(vm.nowArt, tint, vm.isPlaying)
        val insets = WindowInsets.safeDrawing.asPaddingValues()
        // the height left for the cover and the controls, under the header
        val room = maxHeight - insets.calculateTopPadding() - insets.calculateBottomPadding() - HeaderHeight
        val wide = maxWidth > maxHeight && maxWidth >= 600.dp
        val cs = if (wide) min(min(maxWidth * .34f, room * .74f), 540.dp) else min(min(maxWidth - 72.dp, room * .44f), 420.dp)
        val gap = min(maxWidth * .06f, 88.dp)   // between the cover and the controls, side by side
        Column(
            Modifier.fillMaxSize().verticalScroll(scroll).windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Header(vm, from = album?.title ?: vm.nowFrom, onShelf = album != null)
            // Centred in what's left of the screen; it scrolls instead when there isn't room.
            Column(
                Modifier.fillMaxWidth().heightIn(min = room),
                verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (wide) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(gap)) {
                        Stage(vm, cs, tint, wide = true)
                        Column(Modifier.width(400.dp).arrive(arrived, 120)) { Controls(vm, accent, big = true); UpNext(vm, most = 4) }
                    }
                    // as much below as the header takes above, so it's centred on the screen (when there's room)
                    if (room > cs + 160.dp) Spacer(Modifier.height(HeaderHeight))
                } else {
                    Stage(vm, cs, tint, wide = false)
                    Spacer(Modifier.height(30.dp))
                    Column(Modifier.widthIn(max = 440.dp).fillMaxWidth().arrive(arrived, 120)) { Controls(vm, accent, big = false); UpNext(vm, most = 60) }
                    Spacer(Modifier.height(20.dp))
                }
            }
        }
    }
}

/** Fades up into place, `delay` ms after the screen arrives. */
@Composable
private fun Modifier.arrive(arrived: Boolean, delay: Int): Modifier {
    val p by animateFloatAsState(if (arrived) 1f else 0f, tween(420, delayMillis = delay, easing = OutEasing), label = "arrive")
    val lift = with(LocalDensity.current) { 14.dp.toPx() }
    return this.graphicsLayer { alpha = p; translationY = (1f - p) * lift }
}

/**
 * The cover, blurred into a soft wash of its own colours. A tiny copy (32 px) is drawn into a small
 * square, blurred there (Android 12 and later; stretching the tiny copy already blurs it on any
 * Android), and that square is scaled up to cover the screen: the blur works on a few hundred
 * pixels, not the whole screen, every frame. While the music plays it turns and breathes very
 * slowly, so the screen feels alive without giving you anything to watch. Darker toward the edges
 * and the top and bottom, so the words stay easy to read on any cover.
 */
@Composable
private fun Backdrop(art: String?, tint: Color, playing: Boolean) {
    val ctx = LocalContext.current
    val motion = motionAllowed()
    val phase = remember { mutableFloatStateOf(0f) }
    val live by animateFloatAsState(if (playing && motion) 1f else 0f, tween(1600, easing = OutEasing), label = "live")
    LaunchedEffect(playing && motion) {
        if (!(playing && motion)) return@LaunchedEffect
        var last = withFrameNanos { it }
        while (true) {   // one slow cycle every 40 s
            val now = withFrameNanos { it }
            phase.floatValue = (phase.floatValue + (now - last) / 1_000_000f / 40_000f) % 1f
            last = now
        }
    }
    Box(Modifier.fillMaxSize().background(lerp(Palette.Bg, tint, .35f)))   // until the cover arrives
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val grow = max(maxWidth.value, maxHeight.value) / BackdropSize.value * 1.4f   // the square, scaled past the screen's edges
        Crossfade(
            art, animationSpec = tween(900), label = "backdrop",
            modifier = Modifier.size(BackdropSize).graphicsLayer {
                val t = 2f * PI.toFloat() * phase.floatValue
                val s = grow * (1f + .06f * sin(t) * live)
                scaleX = s; scaleY = s
                rotationZ = 7f * sin(t + 1.3f) * live
            },
        ) { a ->
            if (a != null) AsyncImage(
                model = remember(a) { ImageRequest.Builder(ctx).data(a).size(32).build() },
                contentDescription = null, contentScale = ContentScale.Crop, filterQuality = FilterQuality.High, colorFilter = BackdropColors,
                modifier = Modifier.fillMaxSize()
                    .then(if (Build.VERSION.SDK_INT >= 31) Modifier.blur(10.dp, BlurredEdgeTreatment.Rectangle) else Modifier),
            )
        }
    }
    Box(
        Modifier.fillMaxSize().drawBehind {
            drawRect(Brush.verticalGradient(0f to Color.Black.copy(alpha = .5f), .28f to Color.Black.copy(alpha = .14f), .7f to Color.Black.copy(alpha = .2f), 1f to Color.Black.copy(alpha = .66f)))
            drawRect(Brush.radialGradient(0f to Color.Transparent, .55f to Color.Transparent, 1f to Color.Black.copy(alpha = .55f), center = center, radius = size.maxDimension * .72f))
        },
    )
}

/** Richer and darker than the cover itself, so it reads as light behind the music rather than the picture. */
private val BackdropColors = ColorFilter.colorMatrix(ColorMatrix().apply {
    setToSaturation(1.5f)
    timesAssign(ColorMatrix().apply { setToScale(.6f, .6f, .6f, 1f) })
})

/** A light, lively version of the cover's colour for what lights up: readable on the dark backdrop
 *  and in keeping with the artwork. Covers without a real colour (greys, near-black) get warm white. */
fun accentOf(c: Color): Color {
    val hsl = FloatArray(3)
    ColorUtils.colorToHSL(c.toArgb(), hsl)
    if (hsl[1] < .2f || hsl[2] < .07f || hsl[2] > .96f) return Color(0xFFF4EDE4)
    hsl[1] = hsl[1].coerceIn(.5f, .85f)
    hsl[2] = .72f
    return Color(ColorUtils.HSLToColor(hsl))
}

@Composable
private fun Header(vm: AppViewModel, from: String, onShelf: Boolean) {
    Row(Modifier.fillMaxWidth().height(HeaderHeight), verticalAlignment = Alignment.CenterVertically) {
        IconButton(AvIcons.Down, "Close", tint = Palette.Ink, size = 48.dp, iconSize = 26.dp) { vm.showPlayer = false }
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(if (from.isBlank()) "NOW PLAYING" else "PLAYING FROM", color = Palette.Muted, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = .18.em)
            if (from.isNotBlank()) Text(from, color = Palette.Ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        // the album's tracks: only when it's on the shelf
        if (onShelf) IconButton(AvIcons.List, "Album and tracks", tint = Palette.Ink, size = 48.dp, iconSize = 24.dp) { vm.nowAlbumId?.let { vm.openSheet(it) } }
        else Spacer(Modifier.size(48.dp))
    }
}

/** The cover in front of its record. Once the screen is up, the record comes out of the sleeve:
 *  up out of the top (upright), or out to the right (wide). It turns while the music plays. The
 *  cover glows in its own colour, and settles back a little while the music is paused. */
@Composable
private fun Stage(vm: AppViewModel, cs: Dp, tint: Color, wide: Boolean) {
    var out by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(220); out = true }
    val f by animateFloatAsState(if (out) 1f else 0f, tween(500, easing = OpenEasing), label = "out")
    val scale by animateFloatAsState(if (vm.isPlaying) 1f else .9f, spring(dampingRatio = .78f, stiffness = 240f), label = "playing")
    val shape = RoundedCornerShape(10.dp)
    val cover = Modifier.shadow(44.dp, shape, ambientColor = tint, spotColor = tint).clip(shape).background(tint)
    Box(Modifier.graphicsLayer { scaleX = scale; scaleY = scale }) {
        if (wide) Box(Modifier.size(width = cs * 1.25f, height = cs)) {
            Vinyl(
                vm.nowArt, tint, spinning = out && vm.isPlaying, onTap = vm::toggle,
                modifier = Modifier.offset(cs * .03f, cs * .03f).size(cs * .94f).graphicsLayer { translationX = (cs * (.125f + .125f * f)).toPx() },
            )
            AsyncImage(
                model = vm.nowArt, contentDescription = null, contentScale = ContentScale.Crop,
                modifier = Modifier.size(cs).graphicsLayer { translationX = (cs * .125f * (1f - f)).toPx() }.then(cover),
            )
        } else {
            val rise = cs * .19f   // how far the record shows above the sleeve
            Box(Modifier.size(width = cs, height = cs + rise)) {
                Vinyl(
                    vm.nowArt, tint, spinning = out && vm.isPlaying, onTap = vm::toggle,
                    modifier = Modifier.offset(cs * .05f, rise + cs * .05f).size(cs * .9f).graphicsLayer { translationY = -((rise + cs * .05f) * f).toPx() },
                )
                AsyncImage(
                    model = vm.nowArt, contentDescription = null, contentScale = ContentScale.Crop,
                    modifier = Modifier.offset(y = rise).size(cs).then(cover),
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ColumnScope.Controls(vm: AppViewModel, accent: Color, big: Boolean) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {   // centred; a long title scrolls
        Text(
            vm.nowTitle, color = Palette.Ink, fontFamily = FontFamily.Serif, fontSize = if (big) 32.sp else 27.sp, maxLines = 1,
            modifier = Modifier.basicMarquee(iterations = Int.MAX_VALUE, initialDelayMillis = 2000),
        )
    }
    Text(
        vm.nowArtist, color = Color.White.copy(alpha = .62f), fontSize = if (big) 17.sp else 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    )
    Spacer(Modifier.height(if (big) 14.dp else 8.dp))
    SeekBar(vm)
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Toggle(AvIcons.Shuffle, if (vm.shuffleOn) "Shuffle is on" else "Shuffle", on = vm.shuffleOn, accent = accent) { vm.toggleShuffle() }
        IconButton(AvIcons.Prev, "Previous", tint = Palette.Ink, size = 60.dp, iconSize = 32.dp) { vm.prev() }
        Box(
            Modifier.size(if (big) 80.dp else 74.dp).pressable(if (vm.isPlaying) "Pause" else "Play") { vm.toggle() }
                .shadow(18.dp, CircleShape, ambientColor = accent, spotColor = accent).clip(CircleShape).background(Color.White),
            contentAlignment = Alignment.Center,
        ) { Icon(if (vm.isPlaying) AvIcons.Pause else AvIcons.Play, if (vm.isPlaying) "Pause" else "Play", tint = Color(0xFF111111), modifier = Modifier.size(34.dp)) }
        IconButton(AvIcons.Next, "Next", tint = Palette.Ink, size = 60.dp, iconSize = 32.dp) { vm.next() }
        val rep = vm.repeatMode
        Toggle(
            AvIcons.Repeat, when (rep) { Player.REPEAT_MODE_ALL -> "Repeating the album"; Player.REPEAT_MODE_ONE -> "Repeating this track"; else -> "Repeat" },
            on = rep != Player.REPEAT_MODE_OFF, one = rep == Player.REPEAT_MODE_ONE, accent = accent,
        ) { vm.cycleRepeat() }
    }
    Box(Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) { SpeakerPill(vm, accent) }
}

/** Where it's playing: this phone (or the headphones on it), or another speaker, lit in the cover's
 *  colour. Tap to choose: your Spotify speakers while Spotify plays, Android's outputs otherwise. */
@Composable
private fun SpeakerPill(vm: AppViewModel, accent: Color) {
    val w = vm.where
    val color = if (w.remote) accent else Color.White.copy(alpha = .7f)
    Row(
        Modifier.pressable("Choose a speaker") { vm.openSpeakers() }.clip(RoundedCornerShape(50))
            .background(if (w.remote) accent.copy(alpha = .16f) else Color.White.copy(alpha = .09f))
            .padding(start = 14.dp, end = 15.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(AvIcons.forKind(w.kind), null, tint = color, modifier = Modifier.size(18.dp))
        Text(
            if (w.remote) "Playing on ${w.name}" else w.name, color = color, fontSize = 13.sp, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 240.dp),
        )
        Icon(AvIcons.Down, null, tint = color.copy(alpha = .6f), modifier = Modifier.size(14.dp))
    }
}

/** Shuffle and repeat: lit in the cover's colour with a dot beneath when on ("1" for one track). */
@Composable
private fun Toggle(icon: ImageVector, label: String, on: Boolean, accent: Color, one: Boolean = false, onClick: () -> Unit) {
    Box(Modifier.size(52.dp).pressable(label, onClick = onClick).clip(CircleShape), contentAlignment = Alignment.Center) {
        Icon(icon, label, tint = if (on) accent else Color.White.copy(alpha = .55f), modifier = Modifier.size(24.dp))
        if (on) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp).size(4.dp).background(accent, CircleShape))
        if (one) Box(
            Modifier.align(Alignment.TopEnd).padding(top = 9.dp, end = 8.dp).size(14.dp).background(accent, CircleShape),
            contentAlignment = Alignment.Center,
        ) { Text("1", color = Color(0xFF111111), fontSize = 9.sp, fontWeight = FontWeight.Bold) }
    }
}

/** Drag along it (or tap) to move through the track; it moves when you let go. */
@Composable
private fun SeekBar(vm: AppViewModel) {
    var preview by remember { mutableStateOf<Float?>(null) }
    val canSeek = vm.duration > 0
    val real = if (vm.duration > 0) (vm.position.toFloat() / vm.duration).coerceIn(0f, 1f) else 0f
    val shown = remember { Animatable(real) }
    LaunchedEffect(real) {   // glide between the twice-a-second updates; jump on a seek or a new track
        if (real < shown.value || abs(real - shown.value) > .05f) shown.snapTo(real)
        else shown.animateTo(real, tween(500, easing = LinearEasing))
    }
    val f = preview ?: shown.value
    val grow by animateFloatAsState(if (preview != null) 1.25f else 1f, tween(160, easing = OutEasing), label = "thumb")
    val wave = rememberWave(vm.isPlaying)
    Box(
        Modifier.fillMaxWidth().padding(top = 14.dp).height(32.dp)
            .pointerInput(canSeek) { if (canSeek) detectTapGestures { vm.seekTo((it.x / size.width).coerceIn(0f, 1f)) } }
            .pointerInput(canSeek) {
                if (canSeek) detectHorizontalDragGestures(
                    onDragStart = { preview = (it.x / size.width).coerceIn(0f, 1f) },
                    onDragEnd = { preview?.let(vm::seekTo); preview = null },
                    onDragCancel = { preview = null },
                ) { change, _ -> preview = (change.position.x / size.width).coerceIn(0f, 1f); change.consume() }
            }
            .drawBehind {
                drawWave(f, wave, 3.dp.toPx(), 24.dp.toPx(), 4.dp.toPx(), Color.White.copy(alpha = .92f), Color.White.copy(alpha = .2f))
                if (canSeek) drawCircle(Color.White, 7.dp.toPx() * grow, Offset(size.width * f, size.height / 2))
            },
    )
    Row(Modifier.fillMaxWidth()) {
        Text(fmt(((preview ?: real) * vm.duration).toLong()), color = Color.White.copy(alpha = .6f), fontSize = 12.sp)
        Spacer(Modifier.weight(1f))
        Text(fmt(vm.duration), color = Color.White.copy(alpha = .6f), fontSize = 12.sp)
    }
}

/** What plays next. On a wide screen only the next few, so it stays level with the cover. */
@Composable
private fun UpNext(vm: AppViewModel, most: Int) {
    val q = vm.upNext
    if (q.isEmpty()) return
    Box(Modifier.fillMaxWidth().padding(top = 26.dp).height(1.dp).background(Color.White.copy(alpha = .1f)))
    Text("UP NEXT", color = Color.White.copy(alpha = .55f), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = .18.em, modifier = Modifier.padding(top = 16.dp, bottom = 4.dp))
    for (t in q.take(most)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 50.dp).clickable { vm.playQueueItem(t.index) }.padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("${t.number}", color = Color.White.copy(alpha = .35f), fontSize = 14.sp, modifier = Modifier.width(22.dp))
            Text(t.title, color = Palette.Ink, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (t.durationMs > 0) Text(fmt(t.durationMs), color = Color.White.copy(alpha = .35f), fontSize = 12.5.sp)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(Color.White.copy(alpha = .07f)))
    }
    if (q.size > most) Text(
        "and ${q.size - most} more", color = Color.White.copy(alpha = .4f), fontSize = 12.5.sp,
        modifier = Modifier.padding(top = 10.dp, start = 4.dp),
    )
}
