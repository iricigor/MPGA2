package online.iric.galleb.ui

import java.time.LocalDate
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TestTimeSource
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Coordinates
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.OverviewStep
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoOverview
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class OverviewControllerTest {
    private val today = LocalDate.of(2026, 6, 15)
    private val time = TestTimeSource()
    private var problem: Problem? = null
    private var gate: CompletableDeferred<Unit>? = null
    private val steps = mutableListOf<String?>()
    private val days = mutableListOf<LocalDate>()
    private val requests = mutableListOf<Int>()
    private var photos = List(4) { photo(it, "2020-06-15") }

    private fun photo(number: Int, date: String) = OverviewPhoto("p$number", "a", "Alps", date)

    private val source = object : PhotoOverview {
        /** Tells two photos at a time. */
        override suspend fun step(cursor: String?): OverviewStep {
            steps += cursor
            gate?.await()
            problem?.let { throw GalleryException(it) }
            val start = cursor?.toInt() ?: 0
            return OverviewStep(photos.drop(start).take(2), "${start + 2}".takeIf { start + 2 < photos.size })
        }

        override suspend fun onThisDay(today: LocalDate): List<OverviewPhoto> {
            days += today
            problem?.let { throw GalleryException(it) }
            return photos
        }

        override suspend fun open(photos: List<OverviewPhoto>): List<Favorite> {
            requests += photos.size
            problem?.let { throw GalleryException(it) }
            return photos.filter { it.id != "p1" }.map { Favorite(Photo(it.id, "${it.id}.jpg"), it.albumId, it.albumTitle) }
        }
    }
    private val api = object : GallerySource by DemoGallery("Demo Admin", "demo.admin@example.com") {
        override val overview = source
    }

    @Test
    fun `reads all photos once, until they are old or something changed`() = runTest {
        val overview = OverviewController(this, api, time)
        val reader = overview.reader
        reader.start()
        assertTrue(reader.state.value.isRunning)
        advanceUntilIdle()
        assertEquals(OverviewState(photos, isComplete = true), reader.state.value)
        assertEquals(listOf(null, "2"), steps)

        reader.start()
        advanceUntilIdle()
        assertEquals(2, steps.size)
        photos = photos.drop(1)
        overview.onChanged()
        reader.start()
        // The photos from before stay on the screen.
        assertEquals(4, reader.state.value.photos.size)
        advanceUntilIdle()
        assertEquals(photos, reader.state.value.photos)
        time += 11.minutes
        reader.start()
        advanceUntilIdle()
        assertEquals(6, steps.size)
    }

    @Test
    fun `keeps what it knows when the connection fails, but not without access`() = runTest {
        val reader = OverviewController(this, api, time).reader
        reader.start()
        advanceUntilIdle()
        problem = Problem.Offline
        reader.refresh().join()
        assertEquals(OverviewState(photos, isComplete = true, problem = Problem.Offline), reader.state.value)
        problem = Problem.NoAccess
        reader.start()
        advanceUntilIdle()
        assertEquals(OverviewState(problem = Problem.NoAccess), reader.state.value)
    }

    @Test
    fun `asks for this day once, and stays silent when that fails`() = runTest {
        val overview = OverviewController(this, api, time)
        overview.recall(today)
        overview.permit(true)
        problem = Problem.Offline
        overview.recall(today)
        advanceUntilIdle()
        assertEquals(emptyList<OverviewPhoto>(), overview.memories.value)
        problem = null
        repeat(2) {
            overview.recall(today)
            advanceUntilIdle()
        }
        assertEquals(photos, overview.memories.value)
        assertEquals(2, days.size)
        overview.recall(today, isAsked = true)
        advanceUntilIdle()
        assertEquals(3, days.size)

        // After midnight, the photos of yesterday are gone at once.
        overview.recall(today.plusDays(1))
        assertEquals(emptyList<OverviewPhoto>(), overview.memories.value)
        advanceUntilIdle()
        assertEquals(today.plusDays(1), days.last())
    }

    @Test
    fun `opens many photos in parts, the oldest first`() = runTest {
        photos = List(120) { photo(it, if (it == 0) "" else "2020-01-%02d".format(1 + it % 28)) }
        val opened = OpenedPhotos(this, { 0 }, source::open)
        opened.show("day", photos.take(20))
        advanceUntilIdle()
        assertEquals(19, opened.state.value.photos.size)
        assertFalse(opened.state.value.hasMore)
        assertEquals("p0", opened.state.value.photos.last().photo.id)

        // More photos were found meanwhile.
        opened.show("day", photos)
        advanceUntilIdle()
        assertTrue(opened.state.value.hasMore)
        problem = Problem.Offline
        opened.more()
        advanceUntilIdle()
        assertEquals(Problem.Offline, opened.state.value.problem)
        problem = null
        opened.load()
        advanceUntilIdle()
        opened.follow(opened.state.value.photos.lastIndex)
        advanceUntilIdle()
        assertEquals(photos.filter { it.id != "p1" }.sortedWith(compareBy({ it.date.isEmpty() }, { it.date }, { it.id })).map { it.id },
            opened.state.value.photos.map { it.photo.id })
        assertFalse(opened.state.value.hasMore)
        assertTrue(requests.all { it <= 50 })

        opened.show("other", photos.takeLast(1))
        assertEquals(emptyList<Favorite>(), opened.state.value.photos)
        advanceUntilIdle()
        assertEquals(1, opened.state.value.photos.size)
    }

    @Test
    fun `reads the dates and places of one album from its short list, if the service has one`() = runTest {
        var listSize = 50
        val asked = mutableListOf<String>()
        val listed = Photo(
            "p1", "", captured = "2026-07-01 18:30", location = Coordinates(46.5, 8.0), editVersion = 2, details = DetailsState.Missing,
        )
        val gallery = object : GallerySource by api {
            override suspend fun album(id: String) =
                Album("a", "Alps", AlbumDetails(Role.Reader, "", "", null, 1, null, photoList = listSize))

            override suspend fun photoList(albumId: String) = listOf(listed).also { asked += "list" }
            override suspend fun photos(albumId: String) =
                listOf(listed.copy(name = "p1.jpg", details = DetailsState.Complete)).also { asked += "photos" }
        }
        val expected = listOf(OverviewPhoto("p1", "a", "Alps", "2026-07-01", Coordinates(46.5, 8.0), editVersion = 2))
        assertEquals(expected, gallery.readAlbum("a").photos)
        listSize = 0
        assertEquals(expected, gallery.readAlbum("a").photos)
        assertEquals(listOf("list", "photos"), asked)
    }
}
