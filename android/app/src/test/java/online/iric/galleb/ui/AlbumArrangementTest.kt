package online.iric.galleb.ui

import java.time.LocalDate
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.SearchQuery
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

class AlbumArrangementTest {
    private fun album(title: String, date: String?, location: String = "", cover: Photo? = null) = Album(
        title,
        title,
        AlbumDetails(Role.Reader, "", location, date?.let(LocalDate::parse), 1, cover?.id, cover = cover),
    )

    private val albums = listOf(
        album("Winter", "2025-12-24", "Oslo"),
        album("beach", "2026-06-14"),
        album("Attic", null),
        album("Scans", null, cover = Photo("s", "s", date = "1987")),
        album("Alps", "2026-06-02"),
        Album("closed", "Club", null),
    )

    private fun arrange(query: String = "", sort: AlbumSort = AlbumSort.Newest) =
        arrangeAlbums(albums, query, sort) { it?.value.orEmpty() }

    private fun titles(sort: AlbumSort) = arrange(sort = sort).own.map { it.album.title }

    @Test
    fun `sorts albums by date, with the undated ones last`() {
        assertEquals(listOf("beach", "Alps", "Winter", "Scans", "Attic"), titles(AlbumSort.Newest))
        assertEquals(listOf("2026-06", "2025-12", "1987", null), arrange().periods.map { it.key })
        assertEquals("Scans", titles(AlbumSort.Oldest).first())
        assertEquals("Attic", titles(AlbumSort.Oldest).last())
    }

    @Test
    fun `sorts by name without regard to case, but keeps the months in order`() {
        val arranged = arrange(sort = AlbumSort.Name)
        assertEquals(listOf("Alps", "Attic", "beach", "Scans", "Winter"), arranged.own.map { it.album.title })
        assertEquals("2026-06", arranged.periods.first().key)
    }

    @Test
    fun `begins a year at its first month in either order, but not without a date`() {
        val dates = listOf("2026-06-14", "2026-01-02", "2025-12-24", "1987-05-01", null)
        fun starts(sort: AlbumSort) = arrangeAlbums(dates.map { album(it ?: "Attic", it) }, "", sort) { it?.value.orEmpty() }
            .periods.run { indices.filter { startsYear(it) }.map { get(it).key } }
        assertEquals(listOf("2026-06", "2025-12", "1987-05"), starts(AlbumSort.Newest))
        assertEquals(listOf("1987-05", "2025-12", "2026-01"), starts(AlbumSort.Oldest))
    }

    @Test
    fun `finds albums by title, place and date, and closed ones by title`() {
        assertEquals(listOf("Winter"), arrange(" oslo ").own.map { it.album.title })
        assertEquals(listOf("Scans"), arrange("1987").own.map { it.album.title })
        val closed = arrange("club")
        assertEquals(listOf("Club"), closed.closed.map { it.title })
        assertEquals(emptyList<OwnAlbum>(), closed.own)
    }

    @Test
    fun `finds albums next to the photos of a search, unless a filter is about photos`() {
        fun found(query: SearchQuery) = matchingAlbums(ownAlbums(albums) { it?.value.orEmpty() }, query).map { it.album.title }
        assertEquals(listOf("Winter"), found(SearchQuery("ÓSLO win")))
        assertEquals(listOf("beach", "Alps"), found(SearchQuery("2026-06")))
        // The user cannot open this one.
        assertEquals(emptyList<String>(), found(SearchQuery("club")))
        assertEquals(emptyList<String>(), found(SearchQuery("winter", tag = "Snow")))
        assertEquals(emptyList<String>(), found(SearchQuery()))
    }

    @Test
    fun `dates an album by its cover, and tries again after a failure`() = runTest {
        var fails = true
        val requests = mutableListOf<String>()
        val covers = CoverDates(this) { albumId, photoId ->
            requests += "$albumId/$photoId"
            if (fails) throw GalleryException(Problem.Offline)
            Photo(photoId, photoId, date = "1987")
        }
        val scans = Album("a", "Scans", AlbumDetails(Role.Reader, "", "", null, 1, "p"))
        val dated = Album("b", "Dated", scans.details!!.copy(date = LocalDate.parse("2026-06-14")))
        covers.find(listOf(scans, dated))
        covers.find(listOf(scans, dated))
        testScheduler.advanceUntilIdle()
        assertEquals(scans, scans.withCover(covers.found.value))
        fails = false
        covers.find(listOf(scans, dated))
        testScheduler.advanceUntilIdle()
        covers.find(listOf(scans, dated))
        assertEquals(listOf("a/p", "a/p"), requests)
        assertEquals("1987", scans.withCover(covers.found.value).details?.cover?.date)
        val recovered = scans.copy(details = scans.details.copy(coverPhotoId = "other"))
        assertEquals(recovered, recovered.withCover(covers.found.value))
    }
}