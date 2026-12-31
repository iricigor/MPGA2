package online.iric.galleb.gallery

import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** The label of the capture date in the properties of a photo. */
const val DATE_TAKEN = "Date taken"

/** The labels of the camera and of the coordinates there. */
const val CAMERA = "Camera"
const val LOCATION = "Location"

/** Where a date comes from, from the most to the least certain. */
enum class DateSource {
    Assigned, Captured, Album, File, Uploaded, Created;

    /** Whether the date only tells when the photo reached the gallery, rather than when it was taken. */
    val isEstimate: Boolean get() = this >= File
}

/** @property value yyyy, yyyy-mm, yyyy-mm-dd or yyyy-mm-dd hh:mm. These sort correctly as text. */
data class BestDate(val value: String, val source: DateSource)

/** Whether nobody knows when this was taken: there is no date, or only an estimate. */
val BestDate?.isUncertain: Boolean get() = this == null || source.isEstimate

/**
 * The best available date of a photo in [album]: it is better to file a photo under the month of its upload than under
 * no month at all, as long as the page tells that this is an estimate.
 */
fun photoDate(photo: Photo?, album: AlbumDetails, zone: ZoneId = ZoneId.systemDefault()): BestDate? {
    if (!photo?.date.isNullOrEmpty()) return BestDate(photo.date, DateSource.Assigned)
    if (!photo?.captured.isNullOrEmpty()) return BestDate(photo.captured, DateSource.Captured)
    album.date?.let { return BestDate(it.toString(), DateSource.Album) }
    localDay(photo?.fileDate, zone)?.let { return BestDate(it, DateSource.File) }
    localDay(photo?.uploadedAt, zone)?.let { return BestDate(it, DateSource.Uploaded) }
    return localDay(album.createdAt, zone)?.let { BestDate(it, DateSource.Created) }
}

/** The best available date of an album: its own, or else that of its cover. */
fun albumDate(album: AlbumDetails, zone: ZoneId = ZoneId.systemDefault()): BestDate? =
    album.date?.let { BestDate(it.toString(), DateSource.Album) } ?: photoDate(album.cover, album, zone)

internal fun localDay(instant: String?, zone: ZoneId = ZoneId.systemDefault()): String? = try {
    instant?.takeIf { it.isNotEmpty() }?.let { Instant.parse(it).atZone(zone).toLocalDate().toString() }
} catch (_: DateTimeException) {
    null
}

/** This "Date taken" property, or empty when it does not start with a day. */
internal fun String.asCaptured(): String = if (CAPTURED.containsMatchIn(this)) this else ""

private val CAPTURED = Regex("""^\d{4}-\d{2}-\d{2}""")

/** @property key yyyy-mm, or yyyy when no month is known, or null for the items without a date. */
data class Period<T>(val key: String?, val items: List<T>)

/**
 * Groups [items] by month, in the order of their dates and otherwise in their own order. Those without a date come last.
 *
 * @param length how much of a date makes a period: 7 for months, or 4 for years.
 */
fun <T> byPeriod(items: List<T>, newestFirst: Boolean = false, length: Int = 7, dateOf: (T) -> String?): List<Period<T>> {
    val (dated, undated) = items.map { it to dateOf(it) }.partition { it.second != null }
    val sorted = if (newestFirst) dated.sortedByDescending { it.second } else dated.sortedBy { it.second }
    val periods = sorted.groupBy({ it.second!!.take(length) }, { it.first }).map { (key, group) -> Period(key, group) }
    return if (undated.isEmpty()) periods else periods + Period(null, undated.map { it.first })
}

/**
 * The date that someone filled in as far as they know it, or null when there is no such date or it has yet to come.
 *
 * @param day needs a [month].
 */
fun partialDate(year: String, month: Int?, day: Int?, today: LocalDate = LocalDate.now()): String? {
    if (!Regex("[0-9]{4}").matches(year) || (month == null && day != null)) return null
    try {
        LocalDate.of(year.toInt(), month ?: 1, day ?: 1)
    } catch (_: DateTimeException) {
        return null
    }
    val date = listOfNotNull(year, month?.let { "%02d".format(java.util.Locale.ROOT, it) }, day?.let { "%02d".format(java.util.Locale.ROOT, it) })
        .joinToString("-")
    return date.takeIf { it >= "1800" && it <= today.toString().take(it.length) }
}