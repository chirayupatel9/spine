package dev.chirayupatel.music.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.ActivityCompat
import coil3.compose.AsyncImage
import dev.chirayupatel.music.device.Microphone
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Visualizer: what the full player's stage shows. The choices as a grid of small drawings; under
 * them, Your own's shape, colour, motion and amount; then what to do when the app can't hear the
 * music. Changes show on the player behind at once. The microphone is asked for only when you pick it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VisualizerSheet(vm: AppViewModel) {
    if (!vm.visSheet) return
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val ctx = LocalContext.current
    val album = vm.albums.firstOrNull { it.id == vm.nowAlbumId }
    val accent = accentOf(parseColor(album?.color, Color(0xFF2A2622)))
    val motion = motionAllowed()
    var refused by remember { mutableStateOf(false) }
    var blocked by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        vm.checkMicrophone()
        if (ok) { refused = false; vm.chooseDeaf(Deaf.MIC) }
        else {
            vm.chooseDeaf(Deaf.MOVE)
            refused = true
            // Android won't ask again: only its settings can allow it now
            blocked = ctx.findActivity()?.let { !ActivityCompat.shouldShowRequestPermissionRationale(it, Microphone.PERMISSION) } ?: false
        }
    }
    ModalBottomSheet(
        onDismissRequest = { vm.visSheet = false }, sheetState = state,
        containerColor = Palette.Card, contentColor = Palette.Ink, scrimColor = Color.Black.copy(alpha = .6f),
    ) {
        BoxWithConstraints {
            val cols = if (maxWidth >= 480.dp) 4 else 3
            val roomy = maxWidth >= 420.dp   // all eight colours in one row
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 32.dp)) {
                Text("Visualizer", fontFamily = FontFamily.Serif, fontSize = 28.sp, color = Palette.Ink)
                if (!motion) Text(
                    "Your device asks for less motion, so visualizers move calmly.",
                    color = Palette.Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp),
                )
                Column(Modifier.padding(top = 16.dp).selectableGroup(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    for (row in VisMode.entries.chunked(cols)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            for (m in row) Tile(m, vm.visMode == m, accent, Modifier.weight(1f)) { vm.chooseVis(m) }
                            repeat(cols - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
                if (vm.visMode == VisMode.OWN) OwnChoices(vm, accent, wide = roomy)

                Heading("When the app can't hear the music")
                Text("Spotify plays in its own player, so the app can't hear it.", color = Palette.Muted, fontSize = 13.sp)
                Column(Modifier.padding(top = 8.dp).selectableGroup()) {
                    for (d in Deaf.entries) DeafRow(
                        d, vm.visDeaf == d, accent,
                        hint = if (d == Deaf.MIC) "Reacts to music playing in the room. The sound stays on this device and isn't recorded." else null,
                    ) {
                        vm.checkMicrophone()
                        if (d != Deaf.MIC || vm.micAllowed) { refused = false; vm.chooseDeaf(d) }
                        else ask.launch(Microphone.PERMISSION)
                    }
                }
                if (refused) {
                    Text("Album Viewer isn't allowed to use the microphone.", color = Palette.Ink, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp))
                    if (blocked) GhostButton("Open settings", Modifier.padding(top = 10.dp)) {
                        ctx.startActivity(
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null))
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Heading(text: String) = Text(
    text, color = Palette.Ink.copy(alpha = .74f), fontFamily = FontFamily.Serif, fontStyle = FontStyle.Italic, fontSize = 16.sp,
    modifier = Modifier.padding(top = 22.dp, bottom = 6.dp),
)

/** One choice: a small drawing of it and its name; the chosen one outlined in the cover's colour. */
@Composable
private fun Tile(mode: VisMode, on: Boolean, accent: Color, modifier: Modifier, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val shape = RoundedCornerShape(12.dp)
    Column(
        modifier.heightIn(min = 88.dp).pressScale(src).clip(shape)
            .border(if (on) 2.dp else 1.dp, if (on) accent else Color.White.copy(alpha = .12f), shape)
            .selectable(on, src, LocalIndication.current, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val ink = if (on) accent else Palette.Ink.copy(alpha = .7f)
        Canvas(Modifier.size(48.dp, 36.dp)) { drawTileIcon(mode, ink) }
        Text(mode.label, color = if (on) Palette.Ink else Palette.Muted, fontSize = 13.sp, maxLines = 1, textAlign = TextAlign.Center)
    }
}

/** Your own: a shape, a colour, how it moves, how much of it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OwnChoices(vm: AppViewModel, accent: Color, wide: Boolean) {
    val own = vm.visOwn
    Heading("Shape")
    Pills(VisShape.entries.map { it.label }, own.shape.ordinal, accent) { vm.chooseOwn(own.copy(shape = VisShape.entries[it])) }
    Heading("Colour")
    FlowRow(Modifier.selectableGroup(), maxItemsInEachRow = if (wide) 8 else 4) {
        for ((key, name) in VisSwatches) {
            val on = own.colour == key
            Box(
                Modifier.size(48.dp).clip(CircleShape)
                    .selectable(on, role = Role.RadioButton) { vm.chooseOwn(own.copy(colour = key)) }
                    .semantics { contentDescription = name },
                contentAlignment = Alignment.Center,
            ) {
                if (on) Box(Modifier.size(42.dp).border(2.dp, Palette.Ink, CircleShape))
                if (key == "cover") AsyncImage(
                    vm.nowArt, null, contentScale = ContentScale.Crop,
                    modifier = Modifier.size(32.dp).clip(CircleShape).background(accent),
                )
                else Box(Modifier.size(32.dp).background(parseColor(key), CircleShape))
            }
        }
    }
    Heading("Motion")
    Pills(listOf("Calm", "Lively"), if (own.calm) 0 else 1, accent) { vm.chooseOwn(own.copy(calm = it == 0)) }
    Heading("Amount")
    Pills(listOf("Fewer", "More"), if (own.more) 1 else 0, accent) { vm.chooseOwn(own.copy(more = it == 1)) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Pills(labels: List<String>, selected: Int, accent: Color, onPick: (Int) -> Unit) {
    FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        labels.forEachIndexed { i, label ->
            val on = i == selected
            val shape = RoundedCornerShape(50)
            Box(
                Modifier.heightIn(min = 48.dp).clip(shape)
                    .background(if (on) accent.copy(alpha = .16f) else Color.Transparent)
                    .border(1.dp, if (on) accent else Color.White.copy(alpha = .14f), shape)
                    .selectable(on, role = Role.RadioButton) { onPick(i) }
                    .padding(horizontal = 18.dp),
                contentAlignment = Alignment.Center,
            ) { Text(label, color = if (on) accent else Palette.Ink, fontSize = 15.sp, fontWeight = FontWeight.Medium) }
        }
    }
}

@Composable
private fun DeafRow(d: Deaf, on: Boolean, accent: Color, hint: String?, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(RoundedCornerShape(12.dp))
            .selectable(on, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.size(22.dp).border(2.dp, if (on) accent else Palette.Muted, CircleShape), contentAlignment = Alignment.Center) {
            if (on) Box(Modifier.size(10.dp).background(accent, CircleShape))
        }
        Column(Modifier.weight(1f)) {
            Text(d.label, color = Palette.Ink, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            if (hint != null) Text(hint, color = Palette.Muted, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp))
        }
    }
}

/** The small drawings on the choices, 48 by 36. */
private fun DrawScope.drawTileIcon(mode: VisMode, ink: Color) {
    val u = size.width / 48f   // one unit of the 48-wide drawing
    val line = Stroke(1.6.dp.toPx(), cap = StrokeCap.Round)
    fun o(x: Float, y: Float) = Offset(x * u, y * u)
    when (mode) {
        VisMode.RECORD -> {   // the record out of its sleeve
            drawCircle(ink, 12f * u, o(31f, 18f), style = line)
            drawCircle(ink, 3.2f * u, o(31f, 18f))
            drawRoundRect(Palette.Card, o(6f, 7f), Size(22f * u, 22f * u), CornerRadius(2f * u))
            drawRoundRect(ink, o(6f, 7f), Size(22f * u, 22f * u), CornerRadius(2f * u), style = line)
        }
        VisMode.SPECTRUM -> {
            val hs = floatArrayOf(10f, 18f, 26f, 20f, 14f, 22f, 9f)
            for ((i, h) in hs.withIndex()) drawRoundRect(ink, o(6f + i * 5.6f, 32f - h), Size(3.6f * u, h * u), CornerRadius(1.8f * u))
        }
        VisMode.METERS -> for ((k, left) in floatArrayOf(2f, 25f).withIndex()) {   // two faces, a scale and a needle each
            drawRoundRect(ink, o(left, 9f), Size(21f * u, 17f * u), CornerRadius(2.5f * u), style = line)
            drawArc(ink, 230f, 80f, false, o(left + 2.5f, 13.5f), Size(16f * u, 16f * u), style = Stroke(1.2.dp.toPx()))
            drawLine(ink, o(left + 10.5f, 24.5f), o(left + (if (k == 0) 15.5f else 8f), 15.5f), 1.4.dp.toPx(), StrokeCap.Round)
        }
        VisMode.SCOPE -> {
            drawRoundRect(ink, o(3f, 5f), Size(42f * u, 26f * u), CornerRadius(4f * u), style = line)
            val p = Path()
            for (i in 0..40) {
                val x = 6f + i * 0.9f
                val y = 18f - 7f * sin(i / 40f * 2f * PI.toFloat() * 2f).toFloat() * (if (i in 8..32) 1f else .5f)
                if (i == 0) p.moveTo(x * u, y * u) else p.lineTo(x * u, y * u)
            }
            drawPath(p, ink, style = line)
        }
        VisMode.RING -> {
            val c = o(24f, 18f)
            drawCircle(ink, 6.5f * u, c, style = line)
            val lens = floatArrayOf(5f, 7f, 4f, 8f, 5f, 6f, 3f, 7f)
            for (i in 0 until 16) {
                val a = 2f * PI.toFloat() * i / 16f
                val len = lens[if (i < 8) i else 15 - i]
                drawLine(ink, Offset(c.x + cos(a) * 9.5f * u, c.y + sin(a) * 9.5f * u), Offset(c.x + cos(a) * (9.5f + len) * u, c.y + sin(a) * (9.5f + len) * u), 1.6.dp.toPx(), StrokeCap.Round)
            }
        }
        VisMode.PARTICLES -> {
            val dots = floatArrayOf(24f, 18f, 2.2f, 17f, 12f, 1.6f, 31f, 13f, 1.8f, 14f, 21f, 1.4f, 34f, 22f, 2f, 21f, 26f, 1.5f, 28f, 8f, 1.2f,
                9f, 15f, 1.1f, 39f, 17f, 1.2f, 19f, 7f, 1f, 30f, 28f, 1.3f, 12f, 27f, 1f, 37f, 9f, 1f, 25f, 31f, 1f)
            for (i in dots.indices step 3) drawCircle(ink, dots[i + 2] * u, o(dots[i], dots[i + 1]))
        }
        VisMode.COLOURS -> {
            drawCircle(ink.copy(alpha = ink.alpha * .45f), 11f * u, o(18f, 16f))
            drawCircle(ink.copy(alpha = ink.alpha * .35f), 10f * u, o(30f, 15f))
            drawCircle(ink.copy(alpha = ink.alpha * .3f), 9f * u, o(24f, 24f))
        }
        VisMode.OWN -> for ((i, knob) in floatArrayOf(30f, 14f, 24f).withIndex()) {
            val y = 9f + i * 9f
            drawLine(ink, o(7f, y), o(41f, y), 1.6.dp.toPx(), StrokeCap.Round)
            drawCircle(Palette.Card, 3.6f * u, o(knob, y))
            drawCircle(ink, 3.6f * u, o(knob, y), style = line)
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
