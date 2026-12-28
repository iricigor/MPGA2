package online.iric.galleb.gallery

import java.time.LocalDate
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OverviewTest {
    private fun photo(id: String, date: String, location: Coordinates? = null) = OverviewPhoto(id, "one", "One", date, location)

    private fun List<OverviewPhoto>.ids() = map { it.id }

    @Test
    fun `only a place on earth is a location`() {
        assertEquals(Coordinates(50.0875, 14.4213), Coordinates.parse("50.08750, 14.42130"))
        assertEquals(Coordinates(-90.0, -180.0), Coordinates.parse("-90, -180"))
        for (text in listOf(null, "", "Prague", "91.00000, 1.00000", "1.00000, 181.00000", "1,2", "50.1, 14.2 km")) {
            assertNull(text, Coordinates.parse(text))
        }
    }

    @Test
    fun `near photos are one group, which comes apart when the map gets closer`() {
        val photos = listOf(
            photo("bridge", "2025-06-01", Coordinates(50.0865, 14.4114)), photo("river", "2025-06-02", Coordinates(50.083, 14.413)),
            photo("harbor", "2024-01-01", Coordinates(45.65, 13.766)), photo("box", "2004"),
        )
        assertEquals(listOf(listOf("river", "bridge", "harbor")), groupPlaces(photos, 0).map { it.photos.ids() })
        val town = groupPlaces(photos, 10)
        assertEquals(listOf("10-river" to listOf("river", "bridge"), "10-harbor" to listOf("harbor")), town.map { it.key to it.photos.ids() })
        assertEquals(listOf("river", "bridge", "harbor"), groupPlaces(photos, 14).map { it.photos.single().id })
        assertEquals("50.08° N, 14.41° E", placeLabel(town[0].location))
        assertEquals("10.00° S, 30.00° W", placeLabel(Coordinates(-10.004, -30.0)))

        assertEquals("a group from before the newer photo", listOf("river", "bridge"), photosOfGroup(photos, "10-bridge").ids())
        assertEquals(listOf("box"), photosOfGroup(photos, UNPLACED).ids())
        assertEquals(emptyList<OverviewPhoto>(), photosOfGroup(photos, "10-gone"))
    }

    @Test
    fun `thousands of photos are grouped quickly`() {
        val many = List(10_000) { photo("p$it", "2025-06-01", Coordinates(it * 7919 % 160 - 80.0, it * 104_729 % 360 - 180.0)) }
        val time = measureTimeMillis {
            for (zoom in listOf(2, 6, 10)) assertEquals(many.size, groupPlaces(many, zoom).sumOf { it.photos.size })
        }
        assertTrue("$time ms", time < 5_000)
    }

    @Test
    fun `a calendar month has photos on known days only, and the others next to it`() {
        val photos = listOf(
            photo("a", "2025-02-28"), photo("b", "2025-02-28"), photo("c", "2025-02"), photo("d", "2025"),
            photo("e", "2024-12-31"), photo("f", "2004"),
        )
        val month = calendarMonth(photos, "2025-02")
        assertEquals(mapOf("2025-02-28" to listOf("a", "b")), month.days.mapValues { it.value.ids() })
        assertEquals(listOf("c") to listOf("d"), month.withoutDay.ids() to month.withoutMonth.ids())
        val months = calendarMonths(photos)
        assertEquals("a year without a known month is reachable too", listOf("2004-01", "2024-12", "2025-02"), months)
        assertEquals(listOf("2025-02", "2025-02", "1999-01"), listOf("2025-02-28", "2025", "1999").map { monthFor(it, months) })
    }

    @Test
    fun `weeks begin on the day that is usual for the person`() {
        val monday = weeksOf("2024-02", firstDay = 1)
        assertEquals(listOf(null, null, null, "2024-02-01", "2024-02-02", "2024-02-03", "2024-02-04"), monday.first())
        assertEquals(listOf("2024-02-26", "2024-02-27", "2024-02-28", "2024-02-29", null, null, null), monday.last())
        assertEquals(listOf(null, null, null, null, "2024-02-01", "2024-02-02", "2024-02-03"), weeksOf("2024-02", firstDay = 7).first())
        assertEquals(4, weeksOf("2021-02", firstDay = 1).size)
    }

    @Test
    fun `photos of 29 February come back on the 28th only in years without that day`() {
        fun isShown(date: String, today: String) = isSameDayBefore(date, LocalDate.parse(today))
        assertTrue(isShown("2020-02-29", "2024-02-29"))
        assertTrue(isShown("2020-02-29", "2025-02-28"))
        assertFalse(isShown("2020-02-29", "2024-02-28"))
        assertFalse(isShown("2020-02-29", "2025-03-01"))
        assertTrue(isShown("2023-02-28", "2025-02-28"))
        for (date in listOf("2025-02-28", "2026-02-28", "2024-02", "2024", "")) assertFalse(date, isShown(date, "2025-02-28"))
        assertEquals(listOf("2028-02-29", "2024-02-29"), todayInEarlierYears(2, LocalDate.parse("2032-02-29")).map { it.toString() })
    }

    @Test
    fun `the demo has places, and photos of the same day in earlier years`() = runBlocking {
        val demo = sampleGallery("Demo Admin", "demo.admin@example.com")
        assertTrue(demo.albumListing().hasOverview)
        val photos = demo.overview.step().photos
        assertEquals(26, photos.size)
        assertEquals(7, groupPlaces(photos, PLACE_ZOOM).size)
        assertEquals(17, photosOfGroup(photos, UNPLACED).size)

        val today = LocalDate.now()
        val found = demo.overview.onThisDay(today)
        assertEquals(4, found.count { it.albumTitle == "Trips over the years" })
        assertTrue(found.all { isSameDayBefore(it.date, today) })
        assertEquals(found.ids(), demo.overview.open(found + photo("gone", "2020")).map { it.photo.id })
    }

    @Test
    fun `the date of an album counts for its photos, but the date on which they were added does not`() = runBlocking {
        val demo = DemoGallery("Demo Admin", "demo.admin@example.com") { file ->
            PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
        }
        for ((title, date) in listOf("Party" to "2025-06-15", "Undated" to "")) {
            val album = demo.createAlbum(AlbumInput(title, "", "", date))
            demo.addPhoto(album.id, "batch", 0, UploadFile("cake.jpg", byteArrayOf(1))) {}
        }
        assertEquals(listOf("Party"), demo.overview.onThisDay(LocalDate.of(2026, 6, 15)).map { it.albumTitle })
        val nextYear = LocalDate.now().plusYears(1)
        assertEquals(emptyList<String>(), demo.overview.onThisDay(nextYear).filter { it.albumTitle == "Undated" })
    }
}
