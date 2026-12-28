package online.iric.galleb.gallery

import java.time.LocalDate
import java.time.Year
import java.time.YearMonth
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.sin

/** In degrees. */
data class Coordinates(val latitude: Double, val longitude: Double) {
    companion object {
        private val PATTERN = Regex("""^(-?\d{1,2}(?:\.\d+)?), (-?\d{1,3}(?:\.\d+)?)$""")

        /** The location in the details of a photo, or null when it is not a place on earth. */
        fun parse(text: String?): Coordinates? {
            val (latitude, longitude) = PATTERN.find(text.orEmpty())?.destructured ?: return null
            return of(latitude.toDouble(), longitude.toDouble())
        }

        fun of(latitude: Double, longitude: Double): Coordinates? =
            Coordinates(latitude, longitude).takeIf { abs(latitude) <= 90 && abs(longitude) <= 180 }
    }
}

/**
 * What the map, the calendar and "On this day" need to know about a photo.
 *
 * @property date yyyy, yyyy-mm or yyyy-mm-dd, as precise as it is known, or empty.
 * @property editVersion goes up whenever the photo is edited or reverted.
 */
data class OverviewPhoto(
    val id: String, val albumId: String, val albumTitle: String, val date: String, val location: Coordinates? = null,
    val editVersion: Int = 0,
) {
    val thumbnail: PhotoImage get() = PhotoImage(albumId, id, PhotoVariant.Thumbnail, version = versionOf(editVersion))
}

/** A part of the photos of all albums. The next one begins at [cursor], which is null after the last. */
data class OverviewStep(val photos: List<OverviewPhoto>, val cursor: String?)

/** Knows when and where the photos of all albums of the user were taken. */
interface PhotoOverview {
    suspend fun step(cursor: String? = null): OverviewStep

    /** The photos that were certainly taken on this day of the year in earlier years. */
    suspend fun onThisDay(today: LocalDate): List<OverviewPhoto>

    /** At most [OPENED_AT_ONCE] of these photos with all that a grid and the viewer show, without those that are gone. */
    suspend fun open(photos: List<OverviewPhoto>): List<Favorite>
}

/** How many photos can be opened at once. */
const val OPENED_AT_ONCE = 50

/** What is known about the [photos] of an album that is already loaded. */
fun overviewOf(album: Album, photos: List<Photo>): List<OverviewPhoto> = photos.map { photo ->
    val date = album.details?.let { photoDate(photo, it) }?.value.orEmpty().take(10)
    OverviewPhoto(photo.id, album.id, album.title, date, photo.location, photo.editVersion ?: 0)
}

// Places

/** Close enough to recognize a neighborhood; closer tiles would tell the map service more than is needed. */
const val CLOSEST_ZOOM = 14

/** At this zoom a group covers about a town, which is how the list names places. */
const val PLACE_ZOOM = 10

/** Groups are at least this far apart, in pixels of the map. */
private const val GROUP_DISTANCE = 64.0

/** The photos without a location, as a group of the map. */
const val UNPLACED = "none"

/**
 * Photos that would overlap on the map.
 *
 * @property key the same for the same photos.
 * @property location where its latest photo was taken.
 * @property photos the latest first.
 */
data class PlaceGroup(val key: String, val location: Coordinates, val photos: List<OverviewPhoto>)

/** A position on a square map of the world, in pixels from its top left corner. */
data class MapPoint(val x: Double, val y: Double)

fun mapSize(zoom: Double): Double = 256 * Math.pow(2.0, zoom)

fun project(place: Coordinates, zoom: Double): MapPoint {
    val size = mapSize(zoom)
    val sine = sin(place.latitude.coerceIn(-85.05, 85.05) * PI / 180)
    return MapPoint((place.longitude / 360 + 0.5) * size, (0.5 - ln((1 + sine) / (1 - sine)) / (4 * PI)) * size)
}

fun latestFirst(photos: List<OverviewPhoto>): List<OverviewPhoto> =
    photos.sortedWith(compareByDescending(OverviewPhoto::date).thenBy(OverviewPhoto::id))

/** Groups the photos that would overlap at this zoom around the latest one of them. */
fun groupPlaces(photos: List<OverviewPhoto>, zoom: Int): List<PlaceGroup> {
    class Group(val center: MapPoint, val photos: MutableList<OverviewPhoto>)

    val groups = mutableListOf<Group>()
    val cells = mutableMapOf<Pair<Int, Int>, MutableList<Group>>()
    for (photo in latestFirst(photos)) {
        val point = project(photo.location ?: continue, zoom.toDouble())
        val (column, row) = floor(point.x / GROUP_DISTANCE).toInt() to floor(point.y / GROUP_DISTANCE).toInt()
        val nearest = (-1..1).flatMap { x -> (-1..1).flatMap { y -> cells[column + x to row + y].orEmpty() } }
            .map { it to hypot(it.center.x - point.x, it.center.y - point.y) }
            .filter { it.second < GROUP_DISTANCE }.minByOrNull { it.second }?.first
        if (nearest != null) {
            nearest.photos += photo
        } else {
            val group = Group(point, mutableListOf(photo))
            groups += group
            cells.getOrPut(column to row, ::mutableListOf) += group
        }
    }
    return groups.map { PlaceGroup("$zoom-${it.photos[0].id}", it.photos[0].location!!, it.photos) }
}

/** The photos of an opened group, also when a newer photo joined it since then. */
fun photosOfGroup(photos: List<OverviewPhoto>, key: String): List<OverviewPhoto> {
    if (key == UNPLACED) return photos.filter { it.location == null }
    val zoom = key.substringBefore('-').toIntOrNull() ?: return emptyList()
    val id = key.substringAfter('-')
    return groupPlaces(photos, zoom).find { group -> group.photos.any { it.id == id } }?.photos.orEmpty()
}

/** Rounded, because a group is not one exact place. */
fun placeLabel(place: Coordinates): String = String.format(
    Locale.ROOT, "%.2f° %s, %.2f° %s",
    abs(place.latitude), if (place.latitude < 0) "S" else "N", abs(place.longitude), if (place.longitude < 0) "W" else "E",
)

// Calendar

/**
 * @property days the photos of each day, by yyyy-mm-dd.
 * @property withoutDay the photos of this month whose day nobody knows.
 * @property withoutMonth the photos of this year whose month nobody knows.
 */
data class CalendarMonth(
    val days: Map<String, List<OverviewPhoto>>, val withoutDay: List<OverviewPhoto>, val withoutMonth: List<OverviewPhoto>,
)

/** @param month yyyy-mm. */
fun calendarMonth(photos: List<OverviewPhoto>, month: String): CalendarMonth = CalendarMonth(
    days = photos.filter { it.date.length == 10 && it.date.startsWith(month) }.groupBy(OverviewPhoto::date),
    withoutDay = photos.filter { it.date == month },
    withoutMonth = photos.filter { it.date == month.take(4) },
)

/** The months to go through, oldest first. A year without any known month is shown at its January. */
fun calendarMonths(photos: List<OverviewPhoto>): List<String> {
    val dates = photos.mapTo(mutableSetOf()) { it.date.take(7) }
    val months = dates.filter { it.length == 7 }
    val years = months.mapTo(mutableSetOf()) { it.take(4) }
    return (months + dates.filter { it.length == 4 && it !in years }.map { "$it-01" }).sorted()
}

/** The month to show for a date of any precision. */
fun monthFor(date: String, months: List<String>): String =
    if (date.length >= 7) date.take(7) else months.lastOrNull { it.startsWith(date) } ?: "$date-01"

/** The days of a month in weeks of seven, with null around them. [firstDay] is 1 for Monday to 7 for Sunday. */
fun weeksOf(month: String, firstDay: Int): List<List<String?>> {
    val shown = YearMonth.parse(month)
    val before = (shown.atDay(1).dayOfWeek.value - firstDay + 7) % 7
    val days = List<String?>(before) { null } + (1..shown.lengthOfMonth()).map { shown.atDay(it).toString() }
    return days.chunked(7) { week -> List(7) { week.getOrNull(it) } }
}

// On this day

/** Whether a date is the same day of an earlier year. A year without 29 February shows those photos on the 28th. */
fun isSameDayBefore(date: String, today: LocalDate): Boolean {
    if (date.length != 10 || date.take(4) >= today.toString().take(4)) return false
    val (day, thisDay) = date.drop(5) to today.toString().drop(5)
    return day == thisDay || (thisDay == "02-28" && day == "02-29" && !Year.isLeap(today.year.toLong()))
}
