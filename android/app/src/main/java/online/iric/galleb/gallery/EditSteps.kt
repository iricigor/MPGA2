package online.iric.galleb.gallery

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlinx.serialization.Serializable

/** The shapes that a crop can keep. [ratio] is the width for a height of 1 in a photo that is wider than high. */
enum class CropShape(val ratio: Double?) {
    Free(null), Original(null), Square(1.0), FourToThree(4.0 / 3), SixteenToNine(16.0 / 9)
}

/**
 * The width of a crop with this shape for a height of 1, both as shares of the frame. Upright photos get upright
 * shapes.
 *
 * @return null when any shape is fine.
 */
fun CropShape.ratioIn(frame: PhotoSize): Double? {
    if (this == CropShape.Original) return 1.0
    val wide = ratio ?: return null
    return (if (frame.width < frame.height) 1 / wide else wide) * frame.height / frame.width
}

/** The largest crop with this ratio, as near to the middle of the present one as the frame allows. */
fun FaceArea.croppedTo(ratio: Double): FaceArea {
    val size = PhotoSize(min(1.0, ratio), min(1.0, 1 / ratio))
    return FaceArea(0.0, 0.0, size.width, size.height)
        .moved(x + (width - size.width) / 2, y + (height - size.height) / 2)
}

/** Moves one corner of a crop that keeps its ratio. The opposite corner stays. */
fun FaceArea.resizedTo(ratio: Double, corner: Corner, across: Double, down: Double, least: PhotoSize): FaceArea {
    val room = PhotoSize(if (corner.isLeft) right else 1 - x, if (corner.isTop) bottom else 1 - y)
    val wider = if (corner.isLeft) -across else across
    val higher = (if (corner.isTop) -down else down) * ratio
    val wanted = width + if (abs(wider) > abs(higher)) wider else higher
    val side = min(max(wanted, max(least.width, least.height * ratio)), min(room.width, room.height * ratio))
    val left = if (corner.isLeft) right - side else x
    val top = if (corner.isTop) bottom - side / ratio else y
    // The sums above can miss the edge by a rounding error.
    return FaceArea(left.coerceIn(0.0, 1.0), top.coerceIn(0.0, 1.0), side.coerceIn(0.0, 1.0), (side / ratio).coerceIn(0.0, 1.0))
}

/** The smallest crop that can still be taken hold of when the frame has this size on the screen. */
fun smallestCrop(frame: PhotoSize, reach: Double) = PhotoSize(
    (reach / frame.width).coerceIn(SMALLEST_CROP, 1.0),
    (reach / frame.height).coerceIn(SMALLEST_CROP, 1.0),
)

/**
 * The size of the unedited photo as people see it, for a picture of it with the given size. Its file can be stored
 * lying down, which only the picture tells.
 */
fun Photo.uprightSize(picture: PhotoSize): PhotoSize = when {
    width <= 0 || height <= 0 -> picture
    (width > height) == (picture.width > picture.height) -> PhotoSize(width, height)
    else -> PhotoSize(height, width)
}

/** How many steps of an open edit can be undone. */
private const val MOST_STEPS = 100

/**
 * The steps of an edit that is still open. A movement shows many of them, but only its end can be undone. It never
 * changes, so that the screen notices every step.
 */
@Serializable
class EditHistory private constructor(
    private val kept: List<PhotoEdit>,
    private val at: Int,
    val current: PhotoEdit,
) {
    constructor(start: PhotoEdit?) : this(listOf(start ?: NO_EDIT), 0, start ?: NO_EDIT)

    val canUndo: Boolean get() = at > 0
    val canRedo: Boolean get() = at < kept.lastIndex

    fun showing(edit: PhotoEdit) = EditHistory(kept, at, edit)

    fun keeping(edit: PhotoEdit = current): EditHistory {
        val tidied = edit.copy(crop = edit.crop.tidied())
        if (tidied == kept[at]) return EditHistory(kept, at, tidied)
        val steps = (kept.take(at + 1) + tidied).takeLast(MOST_STEPS + 1)
        return EditHistory(steps, steps.lastIndex, tidied)
    }

    /** Takes back a movement that did not end. */
    fun dropping() = go(at)

    fun undone() = go(at - 1)

    fun redone() = go(at + 1)

    private fun go(to: Int): EditHistory {
        val index = to.coerceIn(kept.indices)
        return EditHistory(kept, index, kept[index])
    }
}
