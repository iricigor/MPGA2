package online.iric.galleb.gallery

import kotlin.math.max
import kotlin.math.min
import kotlin.math.round
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable

/** The smallest share of a photo's width and height that an area can have. */
const val SMALLEST_FACE = 0.005

private const val PRECISION = 100_000.0

enum class Corner(val isLeft: Boolean, val isTop: Boolean) {
    TopLeft(true, true), TopRight(false, true), BottomLeft(true, false), BottomRight(false, false)
}

/** A square of an image, in pixels. */
data class FaceCrop(val left: Int, val top: Int, val side: Int)

/**
 * An area in a photo, relative to the photo as people see it, so after the rotation stored in its EXIF data: [x] and
 * [y] are the left and top edge, and all four values are fractions between 0 and 1 of the shown width or height.
 * Cropping or rotating a photo therefore has to convert its areas.
 */
@Serializable
data class FaceArea(val x: Double, val y: Double, val width: Double, val height: Double) {
    init {
        require(listOf(x, y, width, height).all { it in 0.0..1.0 })
    }

    val right: Double get() = x + width
    val bottom: Double get() = y + height

    /** Keeps the size; the edges of the photo stop the area. */
    fun moved(across: Double, down: Double) =
        copy(x = limit(x + across, 0.0, 1 - width), y = limit(y + down, 0.0, 1 - height))

    /**
     * Moves one corner, and the area keeps the smallest size at least. The opposite corner stays, unless that size
     * would not fit between it and the edge of the photo.
     */
    fun resized(corner: Corner, across: Double, down: Double, leastWidth: Double, leastHeight: Double): FaceArea {
        val (left, width) = resizedSide(x, right, corner.isLeft, across, leastWidth)
        val (top, height) = resizedSide(y, bottom, corner.isTop, down, leastHeight)
        return FaceArea(left, top, width, height)
    }

    /** In the precision in which areas are stored. */
    fun rounded(): FaceArea {
        val (left, top) = listOf(x, y).map(::roundShare)
        return FaceArea(left, top, roundShare(min(width, 1 - left)), roundShare(min(height, 1 - top)))
    }

    /** The face and a little around it, in an image of the whole photo with this size. */
    fun cropOf(imageWidth: Int, imageHeight: Int): FaceCrop {
        val face = 1.3 * max(width * imageWidth, height * imageHeight)
        val side = min(face, min(imageWidth, imageHeight).toDouble()).roundToInt().coerceAtLeast(1)
        fun start(from: Double, length: Double, total: Int) =
            ((from + length / 2) * total - side / 2.0).roundToInt().coerceIn(0, max(0, total - side))
        return FaceCrop(start(x, width, imageWidth), start(y, height, imageHeight), side)
    }
}

/** The area between two places. Whatever lies outside the photo is cut off. */
fun areaBetween(fromX: Double, fromY: Double, toX: Double, toY: Double): FaceArea {
    val (left, right) = listOf(fromX, toX).map { limit(it, 0.0, 1.0) }.sorted()
    val (top, bottom) = listOf(fromY, toY).map { limit(it, 0.0, 1.0) }.sorted()
    return FaceArea(left, top, right - left, bottom - top)
}

/** @return where the side starts and how long it is. */
private fun resizedSide(start: Double, end: Double, movesStart: Boolean, by: Double, least: Double): Pair<Double, Double> {
    if (movesStart) {
        val fixed = limit(end, least, 1.0)
        val moved = limit(start + by, 0.0, fixed - least)
        return moved to fixed - moved
    }
    val fixed = min(start, 1 - least)
    return fixed to limit(end + by, fixed + least, 1.0) - fixed
}

private fun limit(value: Double, low: Double, high: Double) = min(max(value, low), max(low, high))

private fun roundShare(value: Double) = round(value * PRECISION) / PRECISION
