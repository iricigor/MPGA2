package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Description
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DetailsLoaderTest {
    /** The photos of the album as the gallery service keeps them. */
    private val stored = linkedMapOf<String, Photo>()
    private var page: AlbumPage? = null

    /** The requests so far, as the gallery service answered them at that time. The answers arrive later. */
    private val asked = mutableListOf<List<String>>()
    private var hold: CompletableDeferred<Unit>? = null
    private var failure: Problem? = null
    private var running = 0
    private var mostRunning = 0

    private fun store(size: Int, photoList: Int = 50) {
        repeat(size) { stored["p$it"] = Photo("p$it", "Photo $it.jpg", canDelete = true) }
        page = AlbumPage(Album("a", "Album", AlbumDetails(Role.Reader, "", "", null, size, null, photoList = photoList)), null)
    }

    private fun change(photoId: String, change: Photo.() -> Photo) {
        stored[photoId] = stored.getValue(photoId).change()
    }

    private fun TestScope.loader() = DetailsLoader(backgroundScope, { page }, { change -> page = page?.let(change) }) { photoIds ->
        asked += photoIds
        mostRunning = maxOf(mostRunning, ++running)
        val answer = photoIds.mapNotNull(stored::get)
        val problem = failure
        hold?.await()
        running--
        if (problem != null) throw GalleryException(problem)
        answer
    }

    /** Loads the album, also again. */
    private fun DetailsLoader.open() {
        val listed = stored.values.map {
            Photo(it.id, "", date = it.date, editVersion = it.editVersion, details = DetailsState.Missing, listedTags = it.tags)
        }
        page = page?.let { it.copy(photos = renew(listed, it.photos.orEmpty())) }
    }

    private suspend fun DetailsLoader.problem() = try {
        load()
        null
    } catch (e: GalleryException) {
        e.problem
    }

    private val photos get() = page?.photos.orEmpty()
    private fun List<Photo>.ids() = map { it.id }
    private fun states() = photos.joinToString { "${it.id} ${it.details}" }

    @Test
    fun `asks for each photo once, with at most four requests for one purpose`() = runTest {
        store(320)
        val loader = loader().apply { open() }
        val release = CompletableDeferred<Unit>().also { hold = it }
        val some = async { loader.load(listOf("p7", "p3")) }
        runCurrent()
        val all = async { loader.load() }
        val one = async { loader.load(listOf("p3")) }
        runCurrent()
        assertEquals(listOf(2, 50, 50, 50, 50), asked.map { it.size })
        assertEquals(listOf("p7", "p3"), asked.first())

        release.complete(Unit)
        assertEquals(listOf("p7", "p3"), some.await().ids())
        assertEquals(listOf("p3"), one.await().ids())
        assertEquals(stored.values.toList(), all.await())
        assertEquals(stored.values.toList(), photos)
        assertEquals(stored.keys, asked.flatten().toSet())
        assertEquals(320, asked.flatten().size)
        assertEquals(5, mostRunning)
        assertEquals(stored.values.toList(), loader.load())
        assertEquals(8, asked.size)
    }

    @Test
    fun `changes nothing when a request fails, and tries again when asked to`() = runTest {
        store(3)
        val loader = loader().apply { open() }
        failure = Problem.Offline
        assertEquals(Problem.Offline, loader.problem())
        assertEquals("p0 Missing, p1 Missing, p2 Missing", states())
        failure = null
        assertEquals(stored.values.toList(), loader.load())
    }

    @Test
    fun `removes the photos that are gone`() = runTest {
        store(3)
        val loader = loader().apply { open() }
        stored -= "p1"
        assertEquals(listOf("p2"), loader.load(listOf("p2", "p1")).ids())
        assertEquals("p0 Missing, p2 Complete", states())
        assertEquals(2, page?.album?.details?.photoCount)
        assertEquals(listOf("p0", "p2"), loader.load().ids())
        assertEquals(listOf(listOf("p2", "p1"), listOf("p0")), asked)
    }

    @Test
    fun `completes the photos of an album that is loaded again meanwhile`() = runTest {
        store(120)
        val loader = loader().apply { open() }
        loader.load(listOf("p0"))
        val release = CompletableDeferred<Unit>().also { hold = it }
        val all = async { loader.load() }
        runCurrent()
        stored.keys.forEach { change(it) { copy(name = "New $name") } }
        loader.open()
        assertEquals(listOf(DetailsState.Outdated, DetailsState.Missing), photos.map { it.details }.distinct())

        release.complete(Unit)
        assertEquals(stored.values.drop(1), all.await().drop(1))
        assertEquals(stored.values.drop(1), photos.drop(1))
        assertEquals(stored.values.toList(), loader.load())
    }

    @Test
    fun `asks for nothing when all photos arrived with their details`() = runTest {
        store(3, photoList = 0)
        page = page?.copy(photos = stored.values.toList())
        assertEquals(listOf("p2", "p0"), loader().load(listOf("p2", "p0", "unknown")).ids())
        assertEquals(emptyList<List<String>>(), asked)
    }

    @Test
    fun `an answer undoes nothing that happened since it was asked for`() = runTest {
        store(4)
        val loader = loader().apply { open() }
        val release = CompletableDeferred<Unit>().also { hold = it }
        val all = async { loader.load() }
        runCurrent()
        // The user marks one photo, and another one leaves the album.
        change("p1") { copy(isFavorite = true) }
        loader.changed("p1")
        page = page?.copy(photos = photos.mapNotNull { if (it.id == "p2") null else if (it.id == "p1") it.copy(isFavorite = true) else it })

        release.complete(Unit)
        assertEquals(listOf("p0", "p1", "p3"), all.await().ids())
        assertEquals("p0 Complete, p1 Complete, p3 Complete", states())
        assertEquals(true, page?.photo("p1")?.isFavorite)
        assertEquals(listOf(listOf("p0", "p1", "p2", "p3"), listOf("p1")), asked)
    }

    @Test
    fun `keeps the details from before while the picture is the same`() = runTest {
        store(3)
        stored.keys.forEach { change(it) { copy(editVersion = 0, description = Description("Lake", listOf("old"))) } }
        val loader = loader().apply { open() }
        loader.load(listOf("p0", "p1"))
        change("p0") { copy(name = "Unseen.jpg", date = "2026-07-01", description = Description("Unseen", listOf("new"))) }
        change("p1") { copy(editVersion = 1) }
        loader.open()
        assertEquals("p0 Outdated, p1 Missing, p2 Missing", states())
        val kept = photos.first()
        assertEquals("Photo 0.jpg", kept.name)
        assertEquals("2026-07-01", kept.date)
        assertEquals(Description("Lake", listOf("new")), kept.description)
        assertEquals(true, kept.canDelete)

        // An album that is loaded once more keeps them, too, until the latest ones arrive.
        loader.open()
        assertEquals("p0 Outdated, p1 Missing, p2 Missing", states())
        assertEquals(stored.values.toList(), loader.load())
        assertEquals("p0 Complete, p1 Complete, p2 Complete", states())
    }

    @Test
    fun `takes answers that arrive at once`() = runTest(UnconfinedTestDispatcher()) {
        store(60)
        val loader = loader().apply { open() }
        repeat(2) {
            assertEquals(stored.values.toList(), loader.load())
            loader.open()
        }
        assertEquals(listOf(50, 10, 50, 10), asked.map { it.size })
    }
}
