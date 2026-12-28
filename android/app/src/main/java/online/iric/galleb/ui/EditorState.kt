package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import kotlin.math.abs
import kotlinx.serialization.json.Json
import online.iric.galleb.R
import online.iric.galleb.gallery.Corner
import online.iric.galleb.gallery.CropShape
import online.iric.galleb.gallery.EditHistory
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.MAX_ANGLE
import online.iric.galleb.gallery.NO_EDIT
import online.iric.galleb.gallery.PhotoEdit
import online.iric.galleb.gallery.PhotoSize
import online.iric.galleb.gallery.croppedTo
import online.iric.galleb.gallery.frameOf
import online.iric.galleb.gallery.ratioIn
import online.iric.galleb.gallery.resizedTo
import online.iric.galleb.gallery.turnedLeft
import online.iric.galleb.gallery.turnedRight
import online.iric.galleb.gallery.withAutoColors

/** The tools of the photo editor, which show one group at a time. */
enum class EditorTools { Shape, Color }

/**
 * Tells what an action did.
 *
 * @property value fills the gap in the [text].
 * @property isVisible is false for what everybody notices who sees the photo.
 */
data class EditorMessage(@param:StringRes val text: Int, val value: Any? = null, val isVisible: Boolean = false)

/**
 * What the user does in the photo editor.
 *
 * @property start the edit that the gallery keeps.
 */
@Stable
class EditorState(
    val start: PhotoEdit,
    history: EditHistory = EditHistory(start),
    shape: CropShape = CropShape.Free,
    tools: EditorTools = EditorTools.Shape,
) {
    var history by mutableStateOf(history)
        private set
    var shape by mutableStateOf(shape)
        private set
    var tools by mutableStateOf(tools)
        private set

    /** Whether the user looks at the unedited photo for a moment. */
    var isComparing by mutableStateOf(false)
        private set
    var message by mutableStateOf<EditorMessage?>(null)
        private set

    /** The size of the unedited photo as people see it, or null until it is loaded. */
    var photo by mutableStateOf<PhotoSize?>(null)

    val edit: PhotoEdit get() = history.current
    val isChanged: Boolean get() = edit != start

    /** Whether the crop can be changed on the photo, which then also shows what is cut off. */
    val showsCrop: Boolean get() = tools == EditorTools.Shape && !isComparing

    /** The edit that is visible right now. */
    val shown: PhotoEdit
        get() = when {
            isComparing -> NO_EDIT
            showsCrop -> edit.copy(crop = NO_EDIT.crop)
            else -> edit
        }

    private val ratio: Double? get() = photo?.let { shape.ratioIn(edit.frameOf(it)) }

    /** Shows a step of a movement that has not ended. */
    fun show(edit: PhotoEdit) {
        isComparing = false
        history = history.showing(edit)
    }

    /** Ends a movement, which can then be undone. */
    fun keep(edit: PhotoEdit = this.edit) {
        isComparing = false
        message = null
        history = history.keeping(edit)
    }

    /** Takes back a movement that did not end. */
    fun drop() {
        history = history.dropping()
    }

    fun choose(tools: EditorTools) {
        drop()
        this.tools = tools
    }

    fun choose(shape: CropShape) {
        drop()
        this.shape = shape
        ratio?.let { keep(edit.copy(crop = edit.crop.croppedTo(it))) }
    }

    fun turnLeft() = turn(edit.turnedLeft())

    fun turnRight() = turn(edit.turnedRight())

    private fun turn(next: PhotoEdit) {
        keep(next)
        val turns = edit.turns
        message = if (turns == 0) EditorMessage(R.string.edit_upright) else EditorMessage(R.string.edit_rotated, turns * 90)
    }

    fun straighten(by: Int) {
        keep(edit.copy(angle = (edit.angle + by).coerceIn(-MAX_ANGLE, MAX_ANGLE)))
        message = EditorMessage(R.string.edit_degrees, signed(edit.angle))
    }

    /** Moves the crop, or one [corner] of it, away from where it was at the start of the movement. */
    fun moveCrop(from: FaceArea, corner: Corner?, across: Double, down: Double, least: PhotoSize) {
        val fixed = ratio
        val crop = when {
            corner == null -> from.moved(across, down)
            fixed == null -> from.resized(corner, across, down, least.width, least.height)
            else -> from.resizedTo(fixed, corner, across, down, least)
        }
        show(edit.copy(crop = crop))
    }

    /** Moves all sides of the crop away from its middle, or towards it when [by] is negative. */
    fun growCrop(by: Double, least: PhotoSize) {
        moveCrop(edit.crop, Corner.TopLeft, -by, -by, least)
        moveCrop(edit.crop, Corner.BottomRight, by, by, least)
    }

    /** @param pixels a small copy of the whole unedited photo. */
    fun enhance(pixels: IntArray) {
        drop()
        val enhanced = edit.withAutoColors(pixels)
        if (enhanced.hasColors) keep(enhanced)
        message = EditorMessage(if (enhanced.hasColors) R.string.edit_enhanced else R.string.edit_balanced, isVisible = true)
    }

    fun undo() = go(history.undone(), R.string.edit_undone)

    fun redo() = go(history.redone(), R.string.edit_redone)

    fun reset() = go(history.dropping().keeping(NO_EDIT), R.string.edit_reset_done)

    private fun go(next: EditHistory, @StringRes text: Int) {
        isComparing = false
        history = next
        message = EditorMessage(text)
        // The crop that came back may have another shape.
        val fixed = ratio ?: return
        if (abs(edit.crop.width / edit.crop.height / fixed - 1) >= 0.02) shape = CropShape.Free
    }

    fun compare(shows: Boolean) {
        if (shows == isComparing) return
        drop()
        isComparing = shows
    }

    fun tell(@StringRes text: Int) {
        message = EditorMessage(text, isVisible = true)
    }

    companion object {
        /** Keeps the open edit while Android turns the screen or removes the app from memory. */
        val Saver = listSaver<EditorState, String>(
            save = {
                listOf(Json.encodeToString(it.start), Json.encodeToString(it.history.dropping()), it.shape.name, it.tools.name)
            },
            restore = { (start, history, shape, tools) ->
                EditorState(
                    Json.decodeFromString(start), Json.decodeFromString(history), CropShape.valueOf(shape), EditorTools.valueOf(tools),
                )
            },
        )
    }
}

/** A setting that can go both ways from zero, such as "+12". */
internal fun signed(value: Int): String = when {
    value > 0 -> "+$value"
    value < 0 -> "−${-value}"
    else -> "0"
}
