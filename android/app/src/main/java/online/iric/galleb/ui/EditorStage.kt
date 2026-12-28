package online.iric.galleb.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.AwaitPointerEventScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import kotlin.math.min
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.gallery.Corner
import online.iric.galleb.gallery.PhotoEdit
import online.iric.galleb.gallery.PhotoPoint
import online.iric.galleb.gallery.PhotoSize
import online.iric.galleb.gallery.colors
import online.iric.galleb.gallery.frameOf
import online.iric.galleb.gallery.shownPoint
import online.iric.galleb.gallery.smallestCrop
import online.iric.galleb.ui.theme.palette

/** How far a screen reader moves the edges of the crop, as a share of the photo. */
private const val SPOKEN_STEP = 0.02

/** Keeps the corners of the crop away from the edges of the screen, where a finger goes back instead. */
private val Margin = 30.dp
private val Reach = 24.dp

/** The photo as it will be saved, or uncut with a movable crop. */
@Composable
fun EditorStage(editor: EditorState, bitmap: Bitmap, isEnabled: Boolean) {
    val photo = editor.photo ?: return
    val image = remember(bitmap) { bitmap.asImageBitmap() }
    BoxWithConstraints(Modifier.fillMaxSize().testTag("editor-stage"), contentAlignment = AbsoluteAlignment.TopLeft) {
        val stage = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        val margin = with(LocalDensity.current) { Margin.toPx() }
        val shown = editor.shown
        val place = placeOf(shown, photo, stage, margin)
        Canvas(Modifier.fillMaxSize()) {
            val filter = if (shown.hasColors) ColorFilter.colorMatrix(ColorMatrix(shown.colors().toFloats())) else null
            clipRect(place.left, place.top, place.right, place.bottom) {
                withTransform({ transform(shown.onto(place, photo, image.width, image.height)) }) {
                    drawImage(image, colorFilter = filter, filterQuality = FilterQuality.Medium)
                }
            }
        }
        if (editor.showsCrop) CropLayer(editor, PhotoFrame(place, stage, leastSide = 0f), isEnabled)
    }
}

/** Where the picture that [shown] makes of the [photo] is on its [stage]. */
internal fun placeOf(shown: PhotoEdit, photo: PhotoSize, stage: Size, margin: Float): Rect {
    val frame = shown.frameOf(photo)
    val width = (frame.width * shown.crop.width).toFloat()
    val height = (frame.height * shown.crop.height).toFloat()
    val scale = min((stage.width - 2 * margin) / width, (stage.height - 2 * margin) / height).coerceAtLeast(0f)
    val size = Size((width * scale).coerceAtLeast(1f), (height * scale).coerceAtLeast(1f))
    return Rect(Offset((stage.width - size.width) / 2, (stage.height - size.height) / 2), size)
}

/** Draws a picture of the unedited [photo] with this many pixels so that the shown part of it fills the [place]. */
internal fun PhotoEdit.onto(place: Rect, photo: PhotoSize, width: Int, height: Int): Matrix {
    fun corner(x: Double, y: Double) = shownPoint(photo, PhotoPoint(x, y)).let {
        Offset((place.left + it.x * place.width).toFloat(), (place.top + it.y * place.height).toFloat())
    }
    val start = corner(0.0, 0.0)
    val across = (corner(1.0, 0.0) - start) / width.toFloat()
    val down = (corner(0.0, 1.0) - start) / height.toFloat()
    return Matrix().apply {
        this[0, 0] = across.x
        this[0, 1] = across.y
        this[1, 0] = down.x
        this[1, 1] = down.y
        this[3, 0] = start.x
        this[3, 1] = start.y
    }
}

/** Darkens what is cut off, and lets a finger, a keyboard or a screen reader change the crop. */
@Composable
private fun CropLayer(editor: EditorState, frame: PhotoFrame, isEnabled: Boolean) {
    val reach = with(LocalDensity.current) { Reach.toPx() }
    val least = smallestCrop(PhotoSize(frame.photo.width.toDouble(), frame.photo.height.toDouble()), reach.toDouble())
    val now by rememberUpdatedState(frame to least)
    val moving = if (!isEnabled) Modifier else Modifier.pointerInput(editor) {
        awaitEachGesture { useFinger(editor, reach) { now } }
    }
    val crop = editor.edit.crop
    val box = frame.boxOf(crop)
    Box(
        Modifier.fillMaxSize().testTag("crop-layer").then(moving).drawBehind {
            clipRect(box.left, box.top, box.right, box.bottom, ClipOp.Difference) {
                drawRect(Color.Black.copy(alpha = 0.6f), frame.photo.topLeft, frame.photo.size)
            }
        },
        contentAlignment = AbsoluteAlignment.TopLeft,
    ) {
        val interactions = remember { MutableInteractionSource() }
        val isFocused by interactions.collectIsFocusedAsState()
        val description = stringResource(R.string.edit_crop)
        val place = with(crop) { listOf(x, y, width, height).map { (it * 100).roundToInt() } }
            .let { (left, top, width, height) -> stringResource(R.string.face_box_place, left, top, width, height) }
        fun action(label: String, change: () -> Unit) = CustomAccessibilityAction(label) {
            if (isEnabled) {
                change()
                editor.keep()
            }
            isEnabled
        }
        fun move(across: Double, down: Double) = editor.moveCrop(editor.edit.crop, null, across, down, least)
        val steps = listOf(
            action(stringResource(R.string.face_box_left)) { move(-SPOKEN_STEP, 0.0) },
            action(stringResource(R.string.face_box_right)) { move(SPOKEN_STEP, 0.0) },
            action(stringResource(R.string.face_box_up)) { move(0.0, -SPOKEN_STEP) },
            action(stringResource(R.string.face_box_down)) { move(0.0, SPOKEN_STEP) },
            action(stringResource(R.string.face_box_larger)) { editor.growCrop(SPOKEN_STEP / 2, least) },
            action(stringResource(R.string.face_box_smaller)) { editor.growCrop(-SPOKEN_STEP / 2, least) },
        )
        val accent = palette.accent
        Box(
            Modifier
                .at(box)
                .onKeyEvent { isEnabled && useKey(editor, least, it) }
                .focusable(isEnabled, interactions)
                .semantics {
                    contentDescription = description
                    stateDescription = place
                    customActions = steps
                }
                .drawBehind {
                    thirds()
                    outline(accent, (if (isFocused) 4.dp else 2.dp).toPx())
                    dots(accent)
                },
        )
    }
}

/** Lines that help to place what matters and to find the horizon. */
private fun DrawScope.thirds() {
    val color = Color.White.copy(alpha = 0.5f)
    for (part in 1..2) {
        val x = size.width * part / 3
        val y = size.height * part / 3
        drawLine(color, Offset(x, 0f), Offset(x, size.height), 1.dp.toPx())
        drawLine(color, Offset(0f, y), Offset(size.width, y), 1.dp.toPx())
    }
}

/** Arrow keys move the crop, with Shift they change its size. */
private fun useKey(editor: EditorState, least: PhotoSize, event: KeyEvent): Boolean {
    if (event.type != KeyEventType.KeyDown) return false
    val (across, down) = arrowStep(event.key, isSmall = event.isCtrlPressed) ?: return false
    editor.moveCrop(editor.edit.crop, if (event.isShiftPressed) Corner.BottomRight else null, across, down, least)
    editor.keep()
    return true
}

/**
 * Follows one finger, which drags a corner or else moves the whole crop. A second finger takes the movement back.
 *
 * @param now tells where the photo is and how small the crop may be.
 */
private suspend fun AwaitPointerEventScope.useFinger(editor: EditorState, reach: Float, now: () -> Pair<PhotoFrame, PhotoSize>) {
    val down = awaitFirstDown(requireUnconsumed = false)
    val (frame, least) = now()
    val before = editor.edit.crop
    val corner = (gripAt(down.position, frame.boxOf(before), reach) as? Grip.Edge)?.corner
    var isMoving = false
    try {
        while (true) {
            val event = awaitPointerEvent()
            val finger = event.changes.find { it.id == down.id }
            if (finger == null || finger.isConsumed || event.changes.count { it.pressed } > 1) return
            if (!finger.pressed) {
                if (isMoving) editor.keep()
                isMoving = false
                return
            }
            val by = finger.position - down.position
            if (!isMoving && by.getDistance() < viewConfiguration.touchSlop) continue
            isMoving = true
            finger.consume()
            editor.moveCrop(
                before, corner, by.x.toDouble() / frame.photo.width, by.y.toDouble() / frame.photo.height, least,
            )
        }
    } finally {
        if (isMoving) editor.drop()
    }
}
