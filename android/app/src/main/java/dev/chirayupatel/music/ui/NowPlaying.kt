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
import androidx.compose.foundation.ScrollState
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
import androidx.compose.foundation.layout.requiredSize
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.max
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.graphics.ColorUtils
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.Player
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import dev.chirayupatel.music.R
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.delay

private val HeaderHeight = 56.dp
// The words: warm white on the dark wall, and the same at 68% for what matters less (7:1 on the wall).
private val Ink = Color(0xFFF3EFE9)
private val Ash = Ink.copy(alpha = .68f)
private val Rule = Ink.copy(alpha = .12f)

/**
 * The full-screen player. It rises from the player bar (tap it, or swipe it up) and goes back down
 * with the chevron, Back, or a swipe down from the top. Swiping the sleeve sideways changes the song
 * (see songSwipe).
 *
 * It's the shelf's own wall, up close: dark plaster with a fine grain, one sleeve hanging on it, and
 * the wall around the sleeve lit in the cover's own colours. The record comes out of the sleeve and
 * turns while the music plays; that, and the line waving, is all that moves on its own. Everything
 * you read stands on the dark wall, set like the back of a sleeve: the song in the serif, the artist
 * in the italic, both on the sleeve's edge. Upright, the words and controls stand under the sleeve;
 * on a wide screen (a tablet, or a phone on its side) beside it, with as much of what's next as fits
 * (Beside), and the record slides out to the right. Either way it's centred on the screen. Paused,
 * the sleeve settles back a little and its light dims, so you can tell from across the room. What
 * lights up (shuffle, repeat, another speaker) takes a colour from the cover.
 *
 * The button by the track list picks a visualizer instead of the record (VisualizerSheet): then the
 * visualizer is what moves on its own, the record stays in its sleeve, and unless the sleeve is still
 * on the stage (Colours), a small copy of it sits beside the song's name.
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
    val motion = motionAllowed()
    val look = lookOf(vm.visMode, vm.visOwn, vm.visDeaf, vm.canHear, vm.micAllowed, motion)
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

    BoxWithConstraints(
        Modifier.fillMaxSize()
            .graphicsLayer { translationY = pull }
            .background(Palette.Bg)
            .pointerInput(Unit) { detectTapGestures { } }   // nothing falls through to the shelf beneath
            .nestedScroll(connection),
    ) {
        Wall()
        val insets = WindowInsets.safeDrawing.asPaddingValues()
        // the height left for the sleeve and the controls, under the header
        val room = maxHeight - insets.calculateTopPadding() - insets.calculateBottomPadding() - HeaderHeight
        val wide = maxWidth > maxHeight && maxWidth >= 600.dp
        val tall = maxHeight >= 480.dp   // a tablet on its side; a phone on its side is shorter, and keeps the phone's sizes
        val cs = if (wide) min(min(maxWidth * .34f, room * .74f), 540.dp) else min(min(maxWidth - 72.dp, room * .44f), 420.dp)
        val gap = min(maxWidth * .06f, 88.dp)   // between the sleeve and the controls, side by side
        Column(
            Modifier.fillMaxSize().verticalScroll(scroll).windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Header(vm, from = album?.title ?: vm.nowFrom, onShelf = album != null, accent = accent)
            // Centred in what's left of the screen; it scrolls instead when there isn't room.
            Column(
                Modifier.fillMaxWidth().heightIn(min = room),
                verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (wide) {
                    // as much below as the header takes above, so it's centred on the screen (when there's room)
                    val below = if (room > cs + 160.dp) HeaderHeight else 0.dp
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(gap)) {
                        Stage(vm, cs, tint, accent, wide = true, look = look)
                        Beside(vm, height = max(room - below, 0.dp), most = 4) { Controls(vm, accent, tint, big = tall, thumb = !look.sleeve) }
                    }
                    Spacer(Modifier.height(below))
                } else {
                    Stage(vm, cs, tint, accent, wide = false, look = look)
                    Spacer(Modifier.height(30.dp))
                    // as wide as the sleeve, so the words start on its edge (wide enough for the controls)
                    Column(Modifier.width(max(cs, 300.dp))) { Controls(vm, accent, tint, big = false, thumb = !look.sleeve); UpNext(vm, most = 60) }
                    Spacer(Modifier.height(20.dp))
                }
            }
        }
    }
}

/** The shelf's dark plaster wall, with its grain. */
@Composable
private fun Wall() {
    val noise = ImageBitmap.imageResource(R.drawable.noise)
    val grain = remember(noise) { ShaderBrush(ImageShader(noise, TileMode.Repeated, TileMode.Repeated)) }
    Box(
        Modifier.fillMaxSize().drawBehind {
            val r = max(size.width, size.height)
            if (r < 1f) return@drawBehind   // a radial gradient needs a radius above zero
            drawRect(Brush.radialGradient(0f to Color(0xFF24201C), .58f to Color(0xFF15120F), 1f to Color(0xFF0D0B09), center = Offset(size.width / 2, size.height * .42f), radius = r * .75f))
            drawRect(grain)
        },
    )
}

/**
 * The wall around the sleeve, lit in the cover's own colours: the cover itself, blurred (a tiny copy
 * stretched, which blurs it on any Android; Android 12 and later soften it more), fading out toward
 * the edges. A new cover fades in over the last.
 */
@Composable
private fun Glow(art: String?, modifier: Modifier) {
    val ctx = LocalContext.current
    Crossfade(
        art, animationSpec = tween(900), label = "glow",
        modifier = modifier
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                drawRect(   // keep the middle, fade toward the edges
                    Brush.radialGradient(
                        0f to Color.Black, .2f to Color.Black, .58f to Color.Black.copy(alpha = .5f), 1f to Color.Transparent,
                        center = center, radius = size.minDimension / 2,
                    ),
                    blendMode = BlendMode.DstIn,
                )
            },
    ) { a ->
        if (a != null) AsyncImage(
            model = remember(a) { ImageRequest.Builder(ctx).data(a).size(32).build() },
            contentDescription = null, contentScale = ContentScale.Crop, filterQuality = FilterQuality.High, colorFilter = GlowColors,
            modifier = Modifier.fillMaxSize().graphicsLayer { alpha = .85f }
                .then(if (Build.VERSION.SDK_INT >= 31) Modifier.blur(48.dp) else Modifier),
        )
    }
}

/** Livelier than the cover itself, a little darker: light on a wall rather than the picture. */
private val GlowColors = ColorFilter.colorMatrix(ColorMatrix().apply {
    setToSaturation(1.7f)
    timesAssign(ColorMatrix().apply { setToScale(.8f, .8f, .8f, 1f) })
})

/** A light, lively version of the cover's colour for what lights up: readable on the dark wall and in
 *  keeping with the artwork. Covers without a real colour (greys, near-black) get warm white. */
fun accentOf(c: Color): Color {
    val hsl = FloatArray(3)
    ColorUtils.colorToHSL(c.toArgb(), hsl)
    if (hsl[1] < .2f || hsl[2] < .07f || hsl[2] > .96f) return Color(0xFFF4EDE4)
    hsl[1] = hsl[1].coerceIn(.5f, .85f)
    hsl[2] = .72f
    return Color(ColorUtils.HSLToColor(hsl))
}

/** The chevron, where it's playing from ("from Head Hunters"), the visualizer, and the album's tracks. */
@Composable
private fun Header(vm: AppViewModel, from: String, onShelf: Boolean, accent: Color) {
    Row(Modifier.fillMaxWidth().height(HeaderHeight), verticalAlignment = Alignment.CenterVertically) {
        IconButton(AvIcons.Down, "Close the player", tint = Ink, size = 48.dp, iconSize = 26.dp) { vm.showPlayer = false }
        Spacer(Modifier.size(48.dp))   // as wide as the visualizer button, so where it's from stays centred
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            if (from.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically) {
                Text("from ", color = Ash, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 15.sp, maxLines = 1)
                Text(from, color = Ink, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        VisualizerButton(vm, accent)
        // the album's tracks: only when it's on the shelf
        if (onShelf) IconButton(AvIcons.List, "Album and tracks", tint = Ink, size = 48.dp, iconSize = 24.dp) { vm.nowAlbumId?.let { vm.openSheet(it) } }
        else Spacer(Modifier.size(48.dp))
    }
}

/** Opens the choice of visualizer. In the cover's colour when one is chosen, with a dot while the
 *  microphone is listening. */
@Composable
private fun VisualizerButton(vm: AppViewModel, accent: Color) {
    val label = if (vm.micListening) "Visualizer, listening through the microphone" else "Visualizer"
    Box(Modifier.size(48.dp).pressable(label) { vm.visSheet = true }.clip(CircleShape), contentAlignment = Alignment.Center) {
        Icon(AvIcons.Visualizer, label, tint = if (vm.visMode != VisMode.RECORD) accent else Ink, modifier = Modifier.size(24.dp))
        if (vm.micListening) Box(Modifier.align(Alignment.TopEnd).padding(top = 10.dp, end = 10.dp).size(6.dp).background(accent, CircleShape))
    }
}

/** The sleeve in front of its record, with the wall lit around it. Once the screen is up, the record
 *  comes out of the sleeve: up out of the top (upright), or out to the right (wide). It turns while the
 *  music plays. Paused, the sleeve settles back a little and its light dims.
 *
 *  With a visualizer chosen, the stage shows that instead, in the same place, and the light on the
 *  wall stays, fainter. Colours keeps the sleeve (its record back inside) and lights the wall around it
 *  with the cover's own colours, moving. */
@Composable
private fun Stage(vm: AppViewModel, cs: Dp, tint: Color, accent: Color, wide: Boolean, look: Look) {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(220); shown = true }
    val out = shown && look.kind == Kind.RECORD   // behind the colours, the record stays in its sleeve
    val f by animateFloatAsState(if (out) 1f else 0f, tween(500, easing = OpenEasing), label = "out")
    val scale by animateFloatAsState(if (vm.isPlaying) 1f else .9f, spring(dampingRatio = .78f, stiffness = 240f), label = "playing")
    val litState = animateFloatAsState(if (vm.isPlaying) 1f else .5f, tween(700), label = "lit")
    val lit by litState
    val shape = RoundedCornerShape(10.dp)
    val cover = Modifier.shadow(30.dp, shape).clip(shape).background(tint)
    val w = if (wide) cs * 1.25f else cs
    val h = if (wide) cs else cs * 1.19f
    val swipe = rememberSongSwipe()   // sideways: the next song, or the one before
    val motion = motionAllowed()

    // The visualizers' sound, once a frame, and the microphone while it's needed: only while the app is
    // on screen (with the player left open in the background, the player's sound isn't copied either).
    val sound = remember { Sound() }
    val tick = remember { mutableIntStateOf(0) }
    val onScreen = onScreen()
    if (look.kind != Kind.RECORD && onScreen) ListenEachFrame(sound, tick, look, bandCount(look, wide), vm.isPlaying, vm.microphone)
    MicrophoneWhileShown(vm, look.hearing == Hearing.MICROPHONE && look.kind != Kind.RECORD && onScreen)
    val tiny = rememberTinyCover(if (look.kind == Kind.COLOURS || look.kind == Kind.PARTICLES) vm.nowArt else null)
    val tones = tonesOf(tint, accent, look.colour, tiny?.palette, own = look.more != null)
    // Colours: the moving light takes over from the still one once it has the cover, and not before
    // (with no cover yet, or offline, the light around the sleeve stays as it was)
    val washing by animateFloatAsState(if (look.kind == Kind.COLOURS && tiny != null) 1f else 0f, tween(700), label = "wash")

    Box(Modifier.size(w, h).graphicsLayer { scaleX = scale; scaleY = scale }.songSwipe(swipe, vm::next, vm::prev), contentAlignment = Alignment.Center) {
        val glow = Modifier.requiredSize(max(w, h) * 1.84f)
        if (washing < 1f) Glow(vm.nowArt, glow.graphicsLayer { alpha = litState.value * (if (look.sleeve) 1f else .6f) * (1f - washing) })
        if (washing > 0f) Wash(tiny, sound, tick, vm.isPlaying, { litState.value * washing }, motion, glow)
        Box(Modifier.size(w, h).graphicsLayer { translationX = swipe.x; alpha = 1f - min(1f, abs(swipe.x) / size.width) * .55f }) {
            Crossfade(look.kind, animationSpec = tween(260), label = "stage") { kind ->
                if (kind == Kind.RECORD || kind == Kind.COLOURS) Box(Modifier.size(w, h)) {
                    if (wide) {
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
                        Vinyl(
                            vm.nowArt, tint, spinning = out && vm.isPlaying, onTap = vm::toggle,
                            modifier = Modifier.offset(cs * .05f, rise + cs * .05f).size(cs * .9f).graphicsLayer { translationY = -((rise + cs * .05f) * f).toPx() },
                        )
                        AsyncImage(
                            model = vm.nowArt, contentDescription = null, contentScale = ContentScale.Crop,
                            modifier = Modifier.offset(y = rise).size(cs).then(cover),
                        )
                    }
                } else Visualizer(
                    look.copy(kind = kind), sound, tick, tones, vm.nowArt, tint,
                    playing = vm.isPlaying, lit = { (litState.value - .5f) * 2f }, wide = wide, motion = motion, onTap = vm::toggle,
                    modifier = Modifier.size(w, h),
                )
            }
        }
    }
}

/** The microphone listens only while it's wanted (on screen); it stops the moment it isn't (and with
 *  it Android's microphone light). */
@Composable
private fun MicrophoneWhileShown(vm: AppViewModel, on: Boolean) {
    DisposableEffect(on) {
        if (on) vm.listen(true)
        onDispose { if (on) vm.listen(false) }
    }
}

/** Whether the app is on screen (started), not left in the background. */
@Composable
private fun onScreen(): Boolean {
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    return state.isAtLeast(Lifecycle.State.STARTED)
}

/** The song and its artist, set like the back of a sleeve; where it is in the song; the controls; and
 *  where it's playing. While a visualizer has the stage, a small copy of the sleeve sits beside the song. */
@Composable
private fun ColumnScope.Controls(vm: AppViewModel, accent: Color, tint: Color, big: Boolean, thumb: Boolean) {
    if (thumb) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val shape = RoundedCornerShape(6.dp)
        AsyncImage(
            model = vm.nowArt, contentDescription = null, contentScale = ContentScale.Crop,
            modifier = Modifier.size(if (big) 56.dp else 44.dp).shadow(8.dp, shape).clip(shape).background(tint),
        )
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) { SongLines(vm, big) }
    } else SongLines(vm, big)
    Spacer(Modifier.height(if (big) 18.dp else 12.dp))
    SeekBar(vm)
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Toggle(AvIcons.Shuffle, if (vm.shuffleOn) "Shuffle is on" else "Shuffle", on = vm.shuffleOn, accent = accent) { vm.toggleShuffle() }
        IconButton(AvIcons.Prev, "Previous track", tint = Ink, size = 60.dp, iconSize = 32.dp) { vm.prev() }
        Box(
            Modifier.size(if (big) 80.dp else 74.dp).pressable(if (vm.isPlaying) "Pause" else "Play") { vm.toggle() }
                .shadow(14.dp, CircleShape).clip(CircleShape).background(Ink),
            contentAlignment = Alignment.Center,
        ) { Icon(if (vm.isPlaying) AvIcons.Pause else AvIcons.Play, if (vm.isPlaying) "Pause" else "Play", tint = Color(0xFF15120F), modifier = Modifier.size(34.dp)) }
        IconButton(AvIcons.Next, "Next track", tint = Ink, size = 60.dp, iconSize = 32.dp) { vm.next() }
        val rep = vm.repeatMode
        Toggle(
            AvIcons.Repeat, when (rep) { Player.REPEAT_MODE_ALL -> "Repeating the album"; Player.REPEAT_MODE_ONE -> "Repeating this track"; else -> "Repeat" },
            on = rep != Player.REPEAT_MODE_OFF, one = rep == Player.REPEAT_MODE_ONE, accent = accent,
        ) { vm.cycleRepeat() }
    }
    Box(Modifier.padding(top = 14.dp)) { SpeakerPill(vm, accent) }
}

/** The song in the serif, the artist under it in the italic. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SongLines(vm: AppViewModel, big: Boolean) {
    Text(
        vm.nowTitle, color = Ink, fontFamily = FontFamily.Serif, fontSize = if (big) 38.sp else 29.sp, lineHeight = if (big) 42.sp else 33.sp, maxLines = 1,
        modifier = Modifier.fillMaxWidth().basicMarquee(iterations = Int.MAX_VALUE, initialDelayMillis = 2000),   // a long title scrolls
    )
    Text(
        vm.nowArtist, color = Ash, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = if (big) 19.sp else 17.sp,
        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
    )
}

/** Where it's playing: this phone (or the headphones on it), or another speaker, lit in the cover's
 *  colour. Tap to choose: your Spotify speakers while Spotify plays, Android's outputs otherwise. */
@Composable
private fun SpeakerPill(vm: AppViewModel, accent: Color) {
    val w = vm.where
    val color = if (w.remote) accent else Ash
    Row(
        Modifier.heightIn(min = 48.dp).pressable("Choose a speaker") { vm.openSpeakers() }.clip(RoundedCornerShape(50))
            .background(if (w.remote) accent.copy(alpha = .16f) else Ink.copy(alpha = .08f))
            .padding(start = 14.dp, end = 15.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(AvIcons.forKind(w.kind), null, tint = color, modifier = Modifier.size(18.dp))
        Text(
            if (w.remote) "Playing on ${w.name}" else w.name, color = color, fontSize = 14.sp, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 260.dp),
        )
        Icon(AvIcons.Down, null, tint = color.copy(alpha = .6f), modifier = Modifier.size(14.dp))
    }
}

/** Shuffle and repeat: lit in the cover's colour with a dot beneath when on ("1" for one track). */
@Composable
private fun Toggle(icon: ImageVector, label: String, on: Boolean, accent: Color, one: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.size(52.dp).pressable(label, onClick = onClick).clip(CircleShape).semantics { stateDescription = if (on) "On" else "Off" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, label, tint = if (on) accent else Ash, modifier = Modifier.size(24.dp))
        if (on) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp).size(4.dp).background(accent, CircleShape))
        if (one) Box(
            Modifier.align(Alignment.TopEnd).padding(top = 9.dp, end = 8.dp).size(14.dp).background(accent, CircleShape),
            contentAlignment = Alignment.Center,
        ) { Text("1", color = Color(0xFF15120F), fontSize = 9.sp, fontWeight = FontWeight.Bold) }
    }
}

/** Drag along it (or tap) to move through the track; it moves when you let go. To TalkBack it's an
 *  adjustable slider, in seconds. */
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
    val seconds = vm.duration / 1000f
    Box(
        Modifier.fillMaxWidth().height(32.dp)
            .semantics {
                contentDescription = "Position in the track"
                progressBarRangeInfo = ProgressBarRangeInfo(real * seconds, 0f..max(seconds, 0f))
                if (canSeek) setProgress { to -> vm.seekTo((to / seconds).coerceIn(0f, 1f)); true }
            }
            .pointerInput(canSeek) { if (canSeek) detectTapGestures { vm.seekTo((it.x / size.width).coerceIn(0f, 1f)) } }
            .pointerInput(canSeek) {
                if (canSeek) detectHorizontalDragGestures(
                    onDragStart = { preview = (it.x / size.width).coerceIn(0f, 1f) },
                    onDragEnd = { preview?.let(vm::seekTo); preview = null },
                    onDragCancel = { preview = null },
                ) { change, _ -> preview = (change.position.x / size.width).coerceIn(0f, 1f); change.consume() }
            }
            .drawBehind {
                drawWave(f, wave, 3.dp.toPx(), 24.dp.toPx(), 4.dp.toPx(), Ink, Ink.copy(alpha = .2f))
                if (canSeek) drawCircle(Ink, 7.dp.toPx() * grow, Offset(size.width * f, size.height / 2))
            },
    )
    Row(Modifier.fillMaxWidth()) {
        Text(fmt(((preview ?: real) * vm.duration).toLong()), color = Ash, fontSize = 12.5.sp)
        Spacer(Modifier.weight(1f))
        Text(fmt(vm.duration), color = Ash, fontSize = 12.5.sp)
    }
}

/**
 * Beside the sleeve on a wide screen: the controls, then what plays next, as much of it as there's
 * room for under them in the given height. On a tablet that's the next few; on a phone on its side,
 * none. So the column is never taller than the screen, and never pushes the sleeve off it. If even the
 * controls don't fit (a small phone on its side, or large text), they scroll on their own, fading into
 * the wall at the edge where there's more, and the sleeve stays where it is.
 */
@Composable
private fun Beside(vm: AppViewModel, height: Dp, most: Int, controls: @Composable ColumnScope.() -> Unit) {
    val q = vm.upNext
    val scroll = rememberScrollState()
    SubcomposeLayout(Modifier.width(400.dp).heightIn(max = height).fadeEdges(scroll).verticalScroll(scroll)) { c ->
        val loose = c.copy(minHeight = 0, maxHeight = Constraints.Infinity)
        fun part(key: Any, content: @Composable () -> Unit) = subcompose(key, content).single().measure(loose)
        val top = part("controls") { Column { controls() } }
        val left = height.roundToPx() - top.height   // the height left under the controls
        // the heading and as many whole songs as fit in it, then a line for the rest
        val heading = if (q.isEmpty()) null else part("heading") { NextHeading() }
        val songs = mutableListOf<Placeable>()
        var used = heading?.height ?: 0
        for ((i, t) in q.take(most).withIndex()) {
            val song = part("song" to i) { NextSong(vm, t) }
            if (used + song.height > left) break
            songs += song; used += song.height
        }
        fun more(): Placeable? {
            val n = q.size - songs.size
            return if (songs.isEmpty() || n == 0) null else part("more" to n) { NextMore(n) }
        }
        var more = more()
        if (more != null && used + more.height > left) {   // no room for that line: one song fewer
            used -= songs.removeAt(songs.lastIndex).height
            more = more()
        }
        val shown = if (songs.isEmpty()) listOf(top) else listOfNotNull(top, heading) + songs + listOfNotNull(more)
        val total = shown.sumOf { it.height }
        // when it scrolls, a little room after its end, so scrolled all the way it isn't against the screen's edge
        val end = if (total > height.roundToPx()) 16.dp.roundToPx() else 0
        layout(c.maxWidth, total + end) {
            var y = 0
            for (p in shown) { p.place(0, y); y += p.height }
        }
    }
}

/** Where a column scrolls, it fades into the wall at an edge with more beyond it: fully once there's
 *  a fade's length to go, less as it nears the end. */
private fun Modifier.fadeEdges(scroll: ScrollState): Modifier = this
    .graphicsLayer { compositingStrategy = if (scroll.maxValue > 0) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
    .drawWithContent {
        drawContent()
        if (scroll.maxValue == 0) return@drawWithContent
        val l = min(32.dp.toPx(), size.height / 4)
        val above = (scroll.value / l).coerceIn(0f, 1f)
        val beyond = ((scroll.maxValue - scroll.value) / l).coerceIn(0f, 1f)
        val f = l / size.height
        drawRect(
            Brush.verticalGradient(0f to Color.Black.copy(alpha = 1f - above), f to Color.Black, 1f - f to Color.Black, 1f to Color.Black.copy(alpha = 1f - beyond)),
            blendMode = BlendMode.DstIn,
        )
    }

/** What plays next, set like the track list on the back of a sleeve: upright, all of it (beside the
 *  sleeve, Beside shows as much as fits). */
@Composable
private fun UpNext(vm: AppViewModel, most: Int) {
    val q = vm.upNext
    if (q.isEmpty()) return
    NextHeading()
    for (t in q.take(most)) NextSong(vm, t)
    if (q.size > most) NextMore(q.size - most)
}

/** A rule, then "Up next". */
@Composable
private fun NextHeading() {
    Column(Modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().padding(top = 26.dp).height(1.dp).background(Rule))
        Text("Up next", color = Ash, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 15.sp, modifier = Modifier.padding(top = 14.dp, bottom = 2.dp))
    }
}

/** One song to come, with a rule under it: tap to play it. */
@Composable
private fun NextSong(vm: AppViewModel, t: QueueItem) {
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 50.dp).clickable { vm.playQueueItem(t.index) }.padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("${t.number}", color = Ash, fontSize = 13.sp, modifier = Modifier.width(22.dp))
            Text(t.title, color = Ink, fontFamily = FontFamily.Serif, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (t.durationMs > 0) Text(fmt(t.durationMs), color = Ash, fontSize = 13.sp)
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(Rule))
    }
}

/** How many more come after the songs shown. */
@Composable
private fun NextMore(n: Int) {
    Text(
        "and $n more", color = Ash, fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 14.sp,
        modifier = Modifier.padding(top = 10.dp, start = 4.dp),
    )
}
