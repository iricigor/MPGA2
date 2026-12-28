package online.iric.galleb.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.key.Key
import kotlin.math.min
import online.iric.galleb.gallery.Corner
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.SMALLEST_FACE
import online.iric.galleb.gallery.areaBetween

/** How far an arrow key moves the edges of a box, as a share of the photo. */
private const val STEP = 0.01
private const val SMALL_STEP = 0.002

/** The size of a new box, as a share of the shorter side of what is visible. */
private const val NEW_BOX = 0.25f

/**
 * Converts between a photo and the screen.
 *
 * @property photo where the photo is on its [stage], in pixels. An enlarged photo is larger than the stage.
 * @property leastSide the shortest side of a box that a finger can still handle, in pixels.
 */
data class PhotoFrame(val photo: Rect, val stage: Size, val leastSide: Float) {
    private val leastWidth get() = (leastSide / photo.width).toDouble().coerceIn(SMALLEST_FACE, 1.0)
    private val leastHeight get() = (leastSide / photo.height).toDouble().coerceIn(SMALLEST_FACE, 1.0)

    fun boxOf(area: FaceArea): Rect {
        val left = photo.left + area.x * photo.width
        val top = photo.top + area.y * photo.height
        return Rect(
            left.toFloat(), top.toFloat(),
            (left + area.width * photo.width).toFloat(), (top + area.height * photo.height).toFloat(),
        )
    }

    fun drawn(from: Offset, to: Offset): FaceArea = areaBetween(
        across(from.x - photo.left), down(from.y - photo.top), across(to.x - photo.left), down(to.y - photo.top),
    )

    fun moved(area: FaceArea, by: Offset): FaceArea = area.moved(across(by.x), down(by.y))

    fun resized(area: FaceArea, corner: Corner, by: Offset): FaceArea =
        area.resized(corner, across(by.x), down(by.y), leastWidth, leastHeight)

    /** Moves all edges away from the middle, or towards it when [by] is negative. */
    fun grown(area: FaceArea, by: Double): FaceArea = area
        .resized(Corner.TopLeft, -by, -by, leastWidth, leastHeight)
        .resized(Corner.BottomRight, by, by, leastWidth, leastHeight)

    fun isTooSmall(area: FaceArea): Boolean = area.width < leastWidth || area.height < leastHeight

    /** A square in the middle of what is visible of the photo. */
    fun newBox(): FaceArea {
        val visible = photo.intersect(Rect(Offset.Zero, stage))
        val half = min(visible.width, visible.height) * NEW_BOX / 2
        val corner = Offset(half, half)
        return drawn(visible.center - corner, visible.center + corner)
    }

    /**
     * Moves the [area] with an arrow key, or changes its size.
     *
     * @return null for other keys.
     */
    fun steered(area: FaceArea, key: Key, resizes: Boolean, isSmall: Boolean): FaceArea? {
        val (across, down) = arrowStep(key, isSmall) ?: return null
        return if (resizes) area.resized(Corner.BottomRight, across, down, leastWidth, leastHeight) else area.moved(across, down)
    }

    private fun across(pixels: Float) = pixels.toDouble() / photo.width
    private fun down(pixels: Float) = pixels.toDouble() / photo.height
}

/** How far an arrow key goes across and down, or null for other keys. */
internal fun arrowStep(key: Key, isSmall: Boolean): Pair<Double, Double>? {
    val step = if (isSmall) SMALL_STEP else STEP
    return when (key) {
        Key.DirectionLeft -> -step to 0.0
        Key.DirectionRight -> step to 0.0
        Key.DirectionUp -> 0.0 to -step
        Key.DirectionDown -> 0.0 to step
        else -> null
    }
}

/** What a finger takes hold of. */
sealed interface Grip {
    /** The photo, on which it draws. */
    data object Nothing : Grip

    data object Box : Grip

    data class Edge(val corner: Corner) : Grip
}

/** @param reach how far from a corner of the [box] a finger may be. Inside a small box there is still room to move it. */
fun gripAt(point: Offset, box: Rect?, reach: Float): Grip {
    if (box == null) return Grip.Nothing
    val inside = Size(min(reach, box.width / 3), min(reach, box.height / 3))
    val corner = Corner.entries.find { corner ->
        val across = if (corner.isLeft) box.left - point.x else point.x - box.right
        val down = if (corner.isTop) box.top - point.y else point.y - box.bottom
        across in -inside.width..reach && down in -inside.height..reach
    }
    return when {
        corner != null -> Grip.Edge(corner)
        box.contains(point) -> Grip.Box
        else -> Grip.Nothing
    }
}
