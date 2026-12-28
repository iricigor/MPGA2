package online.iric.galleb.gallery

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlinx.serialization.Serializable

/*
 * What the steps of a photo edit mean. This repeats api/edit-math.mjs, which the API uses to create the picture that
 * all members see; photo-edits.json holds values that both have to reproduce. In all of these functions, `photo` is
 * the size of the unedited photo as people see it, so after the rotation stored in its EXIF data.
 */

const val MAX_ANGLE = 45

/** The shortest side of a crop, as a share of the picture. */
const val SMALLEST_CROP = 0.05

/** The longest side of the edited picture, in pixels. It is the same as that of other previews. */
const val EDITED_SIDE = 2048

private const val STEPS = 100_000.0
private const val RED = 0.2126
private const val GREEN = 0.7152
private const val BLUE = 0.0722
private val WHOLE = FaceArea(0.0, 0.0, 1.0, 1.0)

data class PhotoSize(val width: Double, val height: Double) {
    constructor(width: Int, height: Int) : this(width.toDouble(), height.toDouble())
}

data class PhotoPoint(val x: Double, val y: Double)

/**
 * The steps of an edit, which apply in this order to the original: quarter [turns] clockwise, an [angle] in degrees
 * clockwise that leaves the largest rectangle without empty corners (the frame), the [crop] as a share of that frame,
 * and one matrix for the three colors.
 */
@Serializable
data class PhotoEdit(
    val turns: Int,
    val angle: Int,
    val crop: FaceArea,
    val brightness: Int,
    val contrast: Int,
    val saturation: Int,
) {
    init {
        require(turns in 0..3 && angle in -MAX_ANGLE..MAX_ANGLE && crop.width > 0 && crop.height > 0)
        require(listOf(brightness, contrast, saturation).all { it in -100..100 })
    }

    val hasColors: Boolean get() = brightness != 0 || contrast != 0 || saturation != 0
}

val NO_EDIT = PhotoEdit(0, 0, WHOLE, 0, 0, 0)

/** Keeps an area inside the picture, with as many digits as are stored. */
fun tidyArea(x: Double, y: Double, width: Double, height: Double): FaceArea {
    val left = tidy(x.coerceIn(0.0, 1.0))
    val top = tidy(y.coerceIn(0.0, 1.0))
    return FaceArea(left, top, tidy(min(width, 1 - left)), tidy(min(height, 1 - top)))
}

fun FaceArea.tidied() = tidyArea(x, y, width, height)

/** Turns the whole edit by 90 degrees clockwise, together with what is cropped. */
fun PhotoEdit.turnedRight() =
    copy(turns = (turns + 1) % 4, crop = tidyArea(1 - crop.y - crop.height, crop.x, crop.height, crop.width))

fun PhotoEdit.turnedLeft() = turnedRight().turnedRight().turnedRight()

private fun PhotoSize.turned(turns: Int) = if (turns % 2 == 1) PhotoSize(height, width) else this

/** The size of what is left after turning and straightening, in pixels of the original. */
fun PhotoEdit.frameOf(photo: PhotoSize): PhotoSize {
    val (width, height) = photo.turned(turns)
    val radians = Math.toRadians(abs(angle).toDouble())
    val scale = 1 / (cos(radians) + max(width / height, height / width) * sin(radians))
    return PhotoSize(width * scale, height * scale)
}

/** The size of the edited picture in whole pixels. It is never larger than what the original has to offer. */
fun PhotoEdit.resultOf(photo: PhotoSize, longest: Int = EDITED_SIDE): PhotoSize {
    val frame = frameOf(photo)
    val width = frame.width * crop.width
    val height = frame.height * crop.height
    val scale = min(1.0, longest / max(width, height))
    return PhotoSize(max(1.0, nearest(width * scale)), max(1.0, nearest(height * scale)))
}

/** Finds the place in the photo that a place in the edited picture shows. Both are fractions. */
fun PhotoEdit.sourcePoint(photo: PhotoSize, place: PhotoPoint): PhotoPoint {
    val (width, height) = photo.turned(turns)
    val frame = frameOf(photo)
    val across = (crop.x + place.x * crop.width - 0.5) * frame.width
    val down = (crop.y + place.y * crop.height - 0.5) * frame.height
    val radians = Math.toRadians(angle.toDouble())
    val turned = PhotoPoint(
        x = 0.5 + (across * cos(radians) + down * sin(radians)) / width,
        y = 0.5 + (down * cos(radians) - across * sin(radians)) / height,
    )
    return (0 until turns).fold(turned) { point, _ -> PhotoPoint(point.y, 1 - point.x) }
}

/** Finds the place in the edited picture where a place of the photo went, which may be outside of it. */
fun PhotoEdit.shownPoint(photo: PhotoSize, place: PhotoPoint): PhotoPoint {
    val (width, height) = photo.turned(turns)
    val frame = frameOf(photo)
    val turned = (0 until turns).fold(place) { point, _ -> PhotoPoint(1 - point.y, point.x) }
    val across = (turned.x - 0.5) * width
    val down = (turned.y - 0.5) * height
    val radians = Math.toRadians(angle.toDouble())
    return PhotoPoint(
        x = ((across * cos(radians) - down * sin(radians)) / frame.width + 0.5 - crop.x) / crop.width,
        y = ((across * sin(radians) + down * cos(radians)) / frame.height + 0.5 - crop.y) / crop.height,
    )
}

/**
 * Where a marked face of the photo is in the edited picture, or null when its middle was cut off. A straightened
 * photo turns the face a little, but its box stays upright and keeps its size.
 */
fun PhotoEdit.shownArea(photo: PhotoSize, area: FaceArea): FaceArea? {
    val center = shownPoint(photo, area.middle)
    if (center.x <= 0 || center.x >= 1 || center.y <= 0 || center.y >= 1) return null
    val size = PhotoSize(area.width * photo.width, area.height * photo.height).turned(turns)
    val frame = frameOf(photo)
    return around(center, size.width / (frame.width * crop.width), size.height / (frame.height * crop.height))
}

/** The opposite of [shownArea]: where a box that was drawn on the edited picture is in the photo. */
fun PhotoEdit.sourceArea(photo: PhotoSize, area: FaceArea): FaceArea {
    val frame = frameOf(photo)
    val size = PhotoSize(area.width * crop.width * frame.width, area.height * crop.height * frame.height).turned(turns)
    return around(sourcePoint(photo, area.middle), size.width / photo.width, size.height / photo.height)
}

/** Three rows of three factors for red, green and blue, and what to add to each of them, for values from 0 to 1. */
class PhotoColors(val rows: List<List<Double>>, val offset: Double) {
    /** In the form that Android and Compose use for the values from 0 to 255. */
    fun toFloats(): FloatArray {
        val add = (offset * 255).toFloat()
        return FloatArray(20).also { values ->
            rows.forEachIndexed { row, factors ->
                factors.forEachIndexed { column, factor -> values[row * 5 + column] = factor.toFloat() }
                values[row * 5 + 4] = add
            }
            values[18] = 1f
        }
    }

    /** Applies the colors to one opaque pixel in the form of [android.graphics.Color]. */
    fun applyTo(pixel: Int): Int {
        val (red, green, blue) = listOf(pixel shr 16 and 255, pixel shr 8 and 255, pixel and 255)
        return rows.fold(255) { color, (a, b, c) ->
            val value = a * red + b * green + c * blue + offset * 255 + 0.5
            (color shl 8) or floor(value.coerceIn(0.0, 255.0)).toInt()
        }
    }
}

/**
 * Brightness multiplies, contrast moves values away from the middle, and saturation moves them away from grey. The
 * result is cut off once, at the end.
 */
fun PhotoEdit.colors(): PhotoColors {
    val strength = 2.0.pow(contrast / 100.0)
    val gain = strength * 2.0.pow(brightness / 100.0)
    val color = 1 + saturation / 100.0
    val rows = List(3) { row ->
        listOf(RED, GREEN, BLUE).mapIndexed { column, share -> gain * (share * (1 - color) + if (row == column) color else 0.0) }
    }
    return PhotoColors(rows, 0.5 * (1 - strength))
}

/**
 * Chooses the colors for the Auto enhance button from the pixels of a small copy of the unedited photo. It stretches
 * the range of tones, within limits, and freshens up pale photos a little.
 */
fun PhotoEdit.withAutoColors(pixels: IntArray): PhotoEdit {
    val tones = IntArray(256)
    var color = 0.0
    for (pixel in pixels) {
        val red = pixel shr 16 and 255
        val green = pixel shr 8 and 255
        val blue = pixel and 255
        tones[min(255, floor(RED * red + GREEN * green + BLUE * blue + 0.5).toInt())]++
        val most = maxOf(red, green, blue)
        if (most > 0) color += (most - minOf(red, green, blue)).toDouble() / most
    }
    // A few very dark or bright pixels do not count.
    val few = pixels.size * 0.005
    val low = firstTone(0..255, tones, few) / 255.0
    val high = firstTone(255 downTo 0, tones, few) / 255.0
    // There is nothing to stretch in a photo of one tone.
    if (high - low < 0.1) return copy(brightness = 0, contrast = 0, saturation = 0)
    val pale = color / pixels.size
    return copy(
        // These two together turn `low` into black and `high` into white.
        brightness = steps(1 / (high + low)).coerceIn(-30, 60),
        contrast = steps(1 + 2 * low / (high - low)).coerceIn(0, 50),
        // Without any color it is a black-and-white photo.
        saturation = if (pale < 0.02) 0 else nearest((0.4 - pale) * 50).toInt().coerceIn(0, 20),
    )
}

private fun firstTone(order: IntProgression, tones: IntArray, few: Double): Int {
    var sum = 0
    return order.firstOrNull { tone ->
        sum += tones[tone]
        sum > few
    } ?: order.last
}

private fun steps(factor: Double) = nearest(100 * log2(factor)).toInt()

private val FaceArea.middle get() = PhotoPoint(x + width / 2, y + height / 2)

private fun around(center: PhotoPoint, width: Double, height: Double): FaceArea {
    val left = max(0.0, center.x - width / 2)
    val top = max(0.0, center.y - height / 2)
    return tidyArea(left, top, min(1.0, center.x + width / 2) - left, min(1.0, center.y + height / 2) - top)
}

private fun tidy(share: Double) = nearest(share * STEPS) / STEPS

/** Rounds a half up, as JavaScript does. */
private fun nearest(value: Double) = floor(value + 0.5)
