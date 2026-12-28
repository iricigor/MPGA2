package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.max
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.ui.theme.palette

/** How far a screen reader moves the edges of a box, as a share of the photo. */
private const val SPOKEN_STEP = 0.02

private val LeastSide = 16.dp
private val Reach = 24.dp
private val LineWidth = 2.dp
private val LabelGap = 6.dp
private val LabelShape = RoundedCornerShape(4.dp)

/**
 * The boxes around faces, and the place to draw them while the user is tagging people.
 *
 * @param photo where the photo is on its [stage].
 * @param open the faces that recognition found and nobody named.
 */
@Composable
fun FaceLayer(controller: FaceTagsController, photo: Rect, stage: Size, open: List<OpenFace> = emptyList()) {
    val density = LocalDensity.current
    val frame = remember(photo, stage, density) { PhotoFrame(photo, stage, with(density) { LeastSide.toPx() }) }
    SideEffect { controller.frame = frame }
    DisposableEffect(controller) { onDispose { controller.frame = null } }
    val draft = controller.draft
    if (draft == null && !controller.showsBoxes) return
    val others = open.filter { it.key != draft?.found?.key }
    val touchable by rememberUpdatedState(others)
    val drawing = if (draft == null) Modifier else Modifier.pointerInput(controller) { awaitEachGesture { useFinger(controller) { touchable } } }
    Box(
        Modifier.fillMaxSize().testTag("face-layer").then(drawing),
        // The boxes have the same place in every language.
        contentAlignment = AbsoluteAlignment.TopLeft,
    ) {
        // Without a guess they only matter to somebody who is naming people.
        others.filter { draft != null || it.person != null }.forEach { face ->
            val name = face.person?.let { stringResource(R.string.recognition_guess, it.name) } ?: stringResource(R.string.recognition_unknown)
            MarkedFace(name, frame.boxOf(face.area), stage, isGuess = true)
        }
        controller.tags.orEmpty().forEach { tag ->
            if (tag.area != null && tag.id != draft?.tag?.id) MarkedFace(tag.person.name, frame.boxOf(tag.area), stage)
        }
        if (draft?.area != null) DraftBox(controller, draft, draft.area, frame)
    }
}

/** A box that only tells whose face it is. The list of names already tells that to a screen reader. */
@Composable
private fun MarkedFace(name: String, box: Rect, stage: Size, isGuess: Boolean = false) {
    if (!box.overlaps(Rect(Offset.Zero, stage))) return
    Box(Modifier.at(box).clearAndSetSemantics { }.drawBehind { outline(Color.White, LineWidth.toPx(), isDashed = isGuess) })
    FaceLabel(name, box, stage, isGuess)
}

/** The box that the user is changing. */
@Composable
private fun DraftBox(controller: FaceTagsController, draft: FaceDraft, area: FaceArea, frame: PhotoFrame) {
    val focus = remember { FocusRequester() }
    val interactions = remember { MutableInteractionSource() }
    val isFocused by interactions.collectIsFocusedAsState()
    LaunchedEffect(controller.wantsFocus) {
        if (controller.wantsFocus != FacePart.Box) return@LaunchedEffect
        controller.wantsFocus = null
        focus.requestFocus()
    }
    val box = frame.boxOf(area)
    val description = draft.name.ifBlank { null }?.let { stringResource(R.string.face_box, it) } ?: stringResource(R.string.face_box_new)
    val place = with(area) { listOf(x, y, width, height).map { (it * 100).roundToInt() } }
        .let { (left, top, width, height) -> stringResource(R.string.face_box_place, left, top, width, height) }
    fun action(label: String, change: PhotoFrame.(FaceArea) -> FaceArea) = CustomAccessibilityAction(label) {
        val current = controller.draft?.area ?: return@CustomAccessibilityAction false
        controller.place(frame.change(current))
        true
    }
    val steps = listOf(
        action(stringResource(R.string.face_box_left)) { it.moved(-SPOKEN_STEP, 0.0) },
        action(stringResource(R.string.face_box_right)) { it.moved(SPOKEN_STEP, 0.0) },
        action(stringResource(R.string.face_box_up)) { it.moved(0.0, -SPOKEN_STEP) },
        action(stringResource(R.string.face_box_down)) { it.moved(0.0, SPOKEN_STEP) },
        action(stringResource(R.string.face_box_larger)) { grown(it, SPOKEN_STEP / 2) },
        action(stringResource(R.string.face_box_smaller)) { grown(it, -SPOKEN_STEP / 2) },
    )
    val accent = palette.accent
    Box(
        Modifier
            .at(box)
            .focusRequester(focus)
            .onKeyEvent { useKey(controller, frame, it) }
            .focusable(interactionSource = interactions)
            .semantics {
                contentDescription = description
                stateDescription = place
                customActions = steps
            }
            .drawBehind {
                outline(accent, (if (isFocused) LineWidth * 2 else LineWidth).toPx())
                dots(accent)
            },
    )
    if (draft.name.isNotBlank()) FaceLabel(draft.name, box, frame.stage)
}

/** The name below a box, or above it where there is no room. */
@Composable
private fun FaceLabel(name: String, box: Rect, stage: Size, isGuess: Boolean = false) {
    Text(
        name,
        Modifier
            .layout { measurable, _ ->
                val label = measurable.measure(Constraints(maxWidth = stage.width.roundToInt()))
                val gap = LabelGap.toPx()
                val below = box.bottom + gap
                val top = if (below + label.height <= stage.height) below else box.top - gap - label.height
                layout(0, 0) {
                    label.place(
                        (box.center.x - label.width / 2).coerceIn(0f, max(0f, stage.width - label.width)).roundToInt(),
                        top.coerceIn(0f, max(0f, stage.height - label.height)).roundToInt(),
                    )
                }
            }
            .clearAndSetSemantics { }
            .widthIn(max = 180.dp)
            .background(photoOverlay, LabelShape)
            .padding(horizontal = 6.dp, vertical = 2.dp),
        color = Color.White,
        fontSize = 13.sp,
        fontStyle = if (isGuess) FontStyle.Italic else FontStyle.Normal,
        overflow = TextOverflow.Ellipsis,
        maxLines = 1,
    )
}

/** Takes the place of [box], also where that lies partly outside of the parent. */
internal fun Modifier.at(box: Rect) = layout { measurable, _ ->
    val content = measurable.measure(
        Constraints.fixed(box.width.roundToInt().coerceAtLeast(1), box.height.roundToInt().coerceAtLeast(1)),
    )
    layout(0, 0) { content.place(box.left.roundToInt(), box.top.roundToInt()) }
}

/** A line that is visible on every photo. */
internal fun DrawScope.outline(color: Color, width: Float, isDashed: Boolean = false) {
    val corner = CornerRadius(4.dp.toPx())
    val dashes = if (isDashed) PathEffect.dashPathEffect(floatArrayOf(6.dp.toPx(), 4.dp.toPx())) else null
    drawRoundRect(Color.Black.copy(alpha = 0.6f), cornerRadius = corner, style = Stroke(width + 2.dp.toPx(), pathEffect = dashes))
    drawRoundRect(color, cornerRadius = corner, style = Stroke(width, pathEffect = dashes))
}

/** The corners, which a finger can drag. */
internal fun DrawScope.dots(color: Color) {
    listOf(Offset.Zero, Offset(size.width, 0f), Offset(0f, size.height), Offset(size.width, size.height)).forEach {
        drawCircle(Color.White, 8.dp.toPx(), it)
        drawCircle(color, 6.dp.toPx(), it)
    }
}

private fun useKey(controller: FaceTagsController, frame: PhotoFrame, event: KeyEvent): Boolean {
    if (event.type != KeyEventType.KeyDown) return false
    val draft = controller.draft ?: return false
    val area = draft.area ?: return false
    val next = frame.steered(area, event.key, resizes = event.isShiftPressed, isSmall = event.isCtrlPressed)
    when {
        next != null -> controller.place(next)
        event.key == Key.Enter || event.key == Key.NumPadEnter || event.key == Key.DirectionCenter -> controller.wantsFocus = FacePart.Name
        event.key == Key.Delete || event.key == Key.Backspace -> {
            if (draft.tag == null) controller.cancel() else controller.remove()
            controller.wantsFocus = FacePart.Name
        }
        else -> return false
    }
    return true
}

/**
 * Follows one finger: it draws a box, moves one or drags a corner. A second finger takes the movement back and enlarges
 * the photo. Short touches stay available for enlarging it with a double tap.
 */
private suspend fun AwaitPointerEventScope.useFinger(controller: FaceTagsController, open: () -> List<OpenFace>) {
    val down = awaitFirstDown(requireUnconsumed = false)
    val frame = controller.frame ?: return
    val before = controller.draft ?: return
    if (controller.isSaving) return
    val grip = gripAt(down.position, before.area?.let(frame::boxOf), Reach.toPx())
    var isMoving = false
    while (true) {
        val event = awaitPointerEvent()
        val finger = event.changes.find { it.id == down.id }
        if (finger == null || event.changes.count { it.pressed } > 1) {
            if (isMoving) controller.restore(before)
            return
        }
        if (!finger.pressed) {
            when {
                finger.isConsumed -> if (isMoving) controller.restore(before)
                !isMoving -> controller.tap(finger.position, frame, open())
                grip == Grip.Nothing -> {
                    if (controller.draft?.area?.let(frame::isTooSmall) == true) controller.restore(before)
                    else if (finger.type == PointerType.Mouse) controller.wantsFocus = FacePart.Name
                }
            }
            return
        }
        val by = finger.position - down.position
        if (!isMoving) {
            if (finger.isConsumed) return
            if (by.getDistance() < viewConfiguration.touchSlop) continue
            if (grip == Grip.Nothing && (before.found != null || before.tag?.let { it.area != null || it.hidden } == true)) {
                // Somebody else. The tag that was open is left when that loses nothing.
                if (!controller.release()) return
                controller.cancel()
            }
            isMoving = true
        }
        finger.consume()
        val area = before.area
        when {
            grip is Grip.Edge && area != null -> controller.place(frame.resized(area, grip.corner, by))
            grip is Grip.Box && area != null -> controller.place(frame.moved(area, by))
            else -> controller.place(frame.drawn(down.position, finger.position))
        }
    }
}

/** Opens the face at this place, with its tag if it has one. The smallest is meant where boxes lie on each other. */
private fun FaceTagsController.tap(point: Offset, frame: PhotoFrame, open: List<OpenFace>) {
    fun size(area: FaceArea) = area.width * area.height
    fun holds(area: FaceArea) = frame.boxOf(area).contains(point)
    val draft = draft ?: return
    val own = draft.area?.takeIf(::holds)
    val tagged = tags.orEmpty().filter { it.id != draft.tag?.id }.mapNotNull { tag -> tag.area?.let { it to { select(tag) } } }
    val found = open.map { face -> face.area to { select(face) } }
    val other = (tagged + found).filter { (area) -> holds(area) }.minByOrNull { (area) -> size(area) }
    when {
        other != null && (own == null || size(other.first) < size(own)) -> other.second()
        own == null && draft.isOpen && !draft.isChanged -> cancel()
    }
}
