package online.iric.galleb.gallery

import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoDatesTest {
    private val zone = ZoneOffset.UTC
    private val dated = AlbumDetails(Role.Reader, "", "", LocalDate.of(2026, 6, 14), 1, null, createdAt = "2026-08-01T10:00:00Z")
    private val undated = dated.copy(date = null)

    @Test
    fun `uses the most certain date that a photo has`() {
        val photo = Photo(
            "p", "p", date = "1987-07", captured = "2025-01-02 03:04", fileDate = "2025-02-03T00:00:00Z",
            uploadedAt = "2026-09-01T00:00:00Z",
        )
        val steps = listOf(
            photo to BestDate("1987-07", DateSource.Assigned),
            photo.copy(date = "") to BestDate("2025-01-02 03:04", DateSource.Captured),
            photo.copy(date = "", captured = "") to BestDate("2025-02-03", DateSource.File),
            photo.copy(date = "", captured = "", fileDate = "") to BestDate("2026-09-01", DateSource.Uploaded),
            photo.copy(date = "", captured = "", fileDate = "nonsense", uploadedAt = "") to BestDate("2026-08-01", DateSource.Created),
        )
        for ((given, expected) in steps) assertEquals(expected, photoDate(given, undated, zone))
        assertEquals(BestDate("2026-06-14", DateSource.Album), photoDate(photo.copy(date = "", captured = ""), dated, zone))
        assertEquals(null, photoDate(Photo("p", "p"), undated.copy(createdAt = null), zone))
    }

    @Test
    fun `tells estimates from dates that somebody or a camera recorded`() {
        assertFalse(BestDate("2026", DateSource.Assigned).isUncertain)
        assertFalse(BestDate("2026-06-14", DateSource.Album).isUncertain)
        assertTrue(BestDate("2026-06-14", DateSource.File).isUncertain)
        assertTrue((null as BestDate?).isUncertain)
    }

    @Test
    fun `dates an album without a date by its cover`() {
        assertEquals(BestDate("2026-06-14", DateSource.Album), albumDate(dated.copy(cover = Photo("p", "p", date = "1990")), zone))
        assertEquals(BestDate("1990", DateSource.Assigned), albumDate(undated.copy(cover = Photo("p", "p", date = "1990")), zone))
        assertEquals(BestDate("2026-08-01", DateSource.Created), albumDate(undated, zone))
    }

    @Test
    fun `uses the day where the user is`() {
        val photo = Photo("p", "p", uploadedAt = "2026-06-30T23:30:00Z")
        assertEquals("2026-07-01", photoDate(photo, undated, ZoneId.of("Europe/Prague"))?.value)
    }

    @Test
    fun `groups by month with undated items last`() {
        val items = listOf("a" to "2026-06-14", "b" to null, "c" to "2025", "d" to "2026-06-02", "e" to "2026-06-14")
        fun keys(newestFirst: Boolean) =
            byPeriod(items, newestFirst) { it.second }.map { (key, group) -> key to group.joinToString("") { it.first } }
        assertEquals(listOf("2025" to "c", "2026-06" to "dae", null to "b"), keys(newestFirst = false))
        assertEquals(listOf("2026-06" to "aed", "2025" to "c", null to "b"), keys(newestFirst = true))
    }

    @Test
    fun `puts the photos of one day in the order of their times`() {
        val photos = listOf(
            Photo("evening", "", captured = "2026-06-14 21:05"),
            Photo("twin", "", captured = "2026-06-14 21:05"),
            Photo("morning", "", captured = "2026-06-14 08:30"),
            Photo("day only", "", date = "2026-06-14"),
            Photo("month only", "", date = "2026-06"),
            Photo("day before", "", captured = "2026-06-13 23:59"),
        )
        fun order(newestFirst: Boolean) =
            byPeriod(photos, newestFirst) { photoDate(it, undated, zone)?.value }.map { (key, group) -> key to group.map { it.id } }
        assertEquals(
            listOf("2026-06" to listOf("month only", "day before", "day only", "morning", "evening", "twin")),
            order(newestFirst = false),
        )
        assertEquals(
            listOf("2026-06" to listOf("evening", "twin", "morning", "day only", "day before", "month only")),
            order(newestFirst = true),
        )
    }

    @Test
    fun `groups by year`() {
        val items = listOf("2026-06-14", "2025", null, "2026-01", "2025-12-31")
        val years = byPeriod(items, length = 4) { it }
        assertEquals(listOf("2025" to listOf("2025", "2025-12-31"), "2026" to listOf("2026-01", "2026-06-14"), null to listOf(null)),
            years.map { it.key to it.items })
    }

    @Test
    fun `accepts only real dates that are not in the future`() {
        val today = LocalDate.of(2026, 7, 20)
        fun date(year: String, month: Int? = null, day: Int? = null) = partialDate(year, month, day, today)
        assertEquals("1987", date("1987"))
        assertEquals("1987-07", date("1987", 7))
        assertEquals("2024-02-29", date("2024", 2, 29))
        assertEquals("2026-07-20", date("2026", 7, 20))
        assertEquals("2026", date("2026"))
        for (invalid in listOf(date(""), date("87"), date("19870"), date("1799"), date("2027"), date("2026", 8),
            date("2026", 7, 21), date("2025", 2, 29), date("2025", null, 3))) assertEquals(null, invalid)
    }
}