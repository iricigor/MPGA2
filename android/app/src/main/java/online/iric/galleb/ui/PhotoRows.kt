package online.iric.galleb.ui

import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.Photo

/** @property height in the unit of the width that the row fills. */
data class PhotoRow(val count: Int, val height: Float)

/**
 * Fills rows from edge to edge with whole photos.
 *
 * A row ends where its height comes closest to the [wanted] one, so that a photo which does not fit is shared between
 * rows instead of leaving its neighbor alone and enlarged.
 *
 * @param ratios the width of each photo divided by its height.
 */
fun photoRows(ratios: List<Float>, width: Float, wanted: Float, gap: Float): List<PhotoRow> {
    val rows = mutableListOf<PhotoRow>()
    var sum = 0f
    var count = 0
    fun height(ratio: Float, photos: Int) = (width - gap * (photos - 1)) / ratio
    fun end(height: Float) {
        rows += PhotoRow(count, height)
        sum = 0f
        count = 0
    }
    for (ratio in ratios) {
        if (count > 0) {
            val without = height(sum, count)
            val including = height(sum + ratio, count + 1)
            if (including < wanted && without / wanted <= wanted / including) end(without)
        }
        sum += ratio
        count++
        if (height(sum, count) <= wanted) end(height(sum, count))
    }
    // The last row keeps the wanted height unless it is almost full already.
    if (count > 0) {
        val full = height(sum, count)
        end(if (full <= wanted * 1.25f) full else wanted)
    }
    return rows
}

/** The shape of the photo in a row. Extreme panoramas are cropped, and a photo of unknown size gets a common shape. */
val Photo.ratio: Float
    get() = when {
        shownWidth > 0 && shownHeight > 0 -> (shownWidth.toFloat() / shownHeight).coerceIn(0.5f, 3f)
        width > 0 && height > 0 -> (width.toFloat() / height).coerceIn(0.5f, 3f)
        else -> 4f / 3
    }

/** A line of the photos of an album. */
sealed interface PhotoLine {
    data class Month(val period: Period<Photo>) : PhotoLine

    /** Photos next to each other, each as wide as its share of the [height]. */
    data class Row(val photos: List<Photo>, val height: Float, val isSquare: Boolean) : PhotoLine {
        fun width(photo: Photo): Float = if (isSquare) height else height * photo.ratio
    }
}

/** @param size the wanted height of a row, or the smallest size of a square. */
fun photoLines(periods: List<Period<Photo>>, width: Float, size: Float, isSquare: Boolean, gap: Float): List<PhotoLine> =
    periods.flatMap { period ->
        val rows = if (isSquare) {
            val columns = maxOf(1, ((width + gap) / (size + gap)).toInt())
            val side = (width - gap * (columns - 1)) / columns
            period.items.chunked(columns) { PhotoLine.Row(it.toList(), side, isSquare = true) }
        } else {
            var start = 0
            photoRows(period.items.map { it.ratio }, width, size, gap).map { row ->
                PhotoLine.Row(period.items.subList(start, start + row.count), row.height, isSquare = false)
                    .also { start += row.count }
            }
        }
        listOf(PhotoLine.Month(period)) + rows
    }
