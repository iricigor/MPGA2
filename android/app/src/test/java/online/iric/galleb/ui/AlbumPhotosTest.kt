package online.iric.galleb.ui

import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.HttpUrl.Companion.toHttpUrl
import okio.Buffer
import okio.BufferedSource
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.DetailedPhoto
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoLink
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AlbumPhotosTest {
    private var album = album()
    private val stored = linkedMapOf<String, Photo>().apply { repeat(3) { put("p$it", Photo("p$it", "Photo $it.jpg", canDelete = true)) } }

    /** What was asked for, and what holds up or replaces an answer. */
    private val asked = mutableListOf<String>()
    private val holds = mutableMapOf<String, CompletableDeferred<Unit>>()
    private val failures = mutableMapOf<String, Problem>()

    private suspend fun <T> answer(request: String, value: () -> T): T {
        asked += request
        val answer = value()
        holds[request]?.await()
        failures[request]?.let { throw GalleryException(it) }
        return answer
    }

    private val api = object : GallerySource by DemoGallery("Demo Admin", "demo.admin@example.com") {
        override suspend fun album(id: String) = answer("album") { album }
        override suspend fun photos(albumId: String) = answer("photos") { stored.values.toList() }
        override suspend fun photoList(albumId: String) = answer("list") {
            stored.values.map { Photo(it.id, "", editVersion = it.editVersion, details = DetailsState.Missing) }
        }
        override suspend fun photo(albumId: String, photoId: String) = answer("photo") { stored.getValue(photoId) }
        override suspend fun detailedPhotos(albumId: String, photoIds: List<String>) = answer("details") {
            photoIds.mapNotNull(stored::get).map { DetailedPhoto(it, PhotoLink("https://example.com/${it.id}".toHttpUrl(), Instant.MAX)) }
        }
    }

    private val links = mutableMapOf<PhotoImage, String>()
    private val reader = object : PhotoReader {
        override suspend fun read(image: PhotoImage): BufferedSource = Buffer()
        override fun keep(image: PhotoImage, link: PhotoLink) = links.set(image, link.url.toString())
    }

    private fun album(photoList: Int = 50, isMember: Boolean = true) =
        Album("a", "Album", if (isMember) AlbumDetails(Role.Reader, "", "", null, 3, null, photoList = photoList) else null)

    private fun TestScope.open(known: Album? = null, linkedId: String? = null) =
        AlbumPhotos(backgroundScope, api, "a", known, PatientReader(reader, StandardTestDispatcher(testScheduler))).also {
            it.linkedId = linkedId
            it.page.refresh()
            runCurrent()
        }

    private val AlbumPhotos.state get() = page.state.value
    private fun AlbumPhotos.states() = state.data?.photos?.joinToString { "${it.id} ${it.details}" }

    @Test
    fun `asks for the list at once when the album is known to have one`() = runTest {
        holds["album"] = CompletableDeferred()
        val photos = open(album)
        assertEquals(setOf("album", "list"), asked.toSet())
        assertNull(photos.states())
        holds.getValue("album").complete(Unit)
        runCurrent()
        assertEquals("p0 Missing, p1 Missing, p2 Missing", photos.states())

        asked.clear()
        assertEquals("p0 Missing, p1 Missing, p2 Missing", open().states())
        assertEquals(listOf("album", "list"), asked)
    }

    @Test
    fun `loads all photos of an older service, and none for others`() = runTest {
        album = album(photoList = 0)
        val photos = open(album)
        assertEquals("p0 Complete, p1 Complete, p2 Complete", photos.states())
        assertEquals(stored.values.toList(), photos.complete())
        assertEquals(listOf("album", "photos"), asked)

        album = album(isMember = false)
        asked.clear()
        open().run {
            assertEquals(AlbumPage(album, null), state.data)
            assertEquals(listOf("album"), asked)
        }
    }

    @Test
    fun `tells why the album itself can't be opened`() = runTest {
        holds["album"] = CompletableDeferred()
        failures["list"] = Problem.Offline
        failures["album"] = Problem.Failed(404, "Gone.")
        val photos = open(album)
        assertNull(photos.state.problem)
        holds.getValue("album").complete(Unit)
        runCurrent()
        assertEquals(Problem.Failed(404, "Gone."), photos.state.problem)
        assertNull(photos.state.data)

        failures -= "album"
        val listed = open(album)
        assertEquals(Problem.Offline, listed.state.problem)
        assertEquals(AlbumPage(album, null), listed.state.data)
    }

    @Test
    fun `shows the photo of a link before the others`() = runTest {
        val list = CompletableDeferred<Unit>().also { holds["list"] = it }
        val photos = open(linkedId = "p1")
        assertEquals(AlbumPage(album, null, stored["p1"]), photos.state.data)
        assertEquals("Photo 1.jpg", photos.state.data?.photo("p1")?.name)
        photos.change("p1") { it.copy(isFavorite = true) }
        list.complete(Unit)
        runCurrent()
        assertEquals("p0 Missing, p1 Outdated, p2 Missing", photos.states())
        assertEquals(true, photos.state.data?.photo("p1")?.isFavorite)
        photos.page.refresh()
        runCurrent()
        assertEquals(listOf("album", "album", "list", "list", "photo"), asked.sorted())

        album = album(photoList = 0)
        holds["photos"] = CompletableDeferred()
        assertEquals(AlbumPage(album, null, stored["p2"]), open(linkedId = "p2").state.data)
    }

    @Test
    fun `goes on without the photo of a link`() = runTest {
        val photo = CompletableDeferred<Unit>().also { holds["photo"] = it }
        val late = open(album, linkedId = "p1")
        assertEquals("p0 Missing, p1 Missing, p2 Missing", late.states())
        photo.complete(Unit)
        runCurrent()
        assertEquals("p0 Missing, p1 Missing, p2 Missing", late.states())

        failures["photo"] = Problem.Failed(404, "Gone.")
        val gone = open(album, linkedId = "p1")
        assertEquals("p0 Missing, p1 Missing, p2 Missing", gone.states())
        assertNull(gone.state.problem)

        album = album(isMember = false)
        failures.clear()
        assertEquals(AlbumPage(album, null), open(linkedId = "p1").state.data)
    }

    @Test
    fun `keeps the photo of a link when the others can't be loaded`() = runTest {
        val list = CompletableDeferred<Unit>().also { holds["list"] = it }
        failures["list"] = Problem.Offline
        val photos = open(linkedId = "p1")
        list.complete(Unit)
        runCurrent()
        assertEquals(Problem.Offline, photos.state.problem)
        assertEquals(AlbumPage(album, null, stored["p1"]), photos.state.data)
        failures.clear()
        photos.page.refresh()
        runCurrent()
        assertEquals("p0 Missing, p1 Outdated, p2 Missing", photos.states())
        assertEquals(1, asked.count { it == "photo" })
    }

    @Test
    fun `keeps the links to thumbnails that come with the details`() = runTest {
        val photos = open()
        photos.nearby.near(listOf("p1"), stored.keys.toList())
        runCurrent()
        assertEquals("p0 Complete, p1 Complete, p2 Complete", photos.states())
        assertEquals("https://example.com/p1", links[stored.getValue("p1").image("a", PhotoVariant.Thumbnail)])
        assertEquals(3, links.size)
    }

    @Test
    fun `asks again for details on their way after a change by the user, but not after one that was only read`() = runTest {
        fun statesAfter(isByUser: Boolean): String? {
            asked.clear()
            holds["details"] = CompletableDeferred()
            val photos = open()
            photos.nearby.near(listOf("p1"), stored.keys.toList())
            runCurrent()
            photos.change("p1", isByUser) { it.copy(commentCount = 1) }
            holds.getValue("details").complete(Unit)
            runCurrent()
            return photos.states()
        }
        assertEquals("p0 Complete, p1 Complete, p2 Complete", statesAfter(isByUser = false))
        assertEquals(1, asked.count { it == "details" })
        assertEquals("p0 Complete, p1 Complete, p2 Complete", statesAfter(isByUser = true))
        assertEquals(2, asked.count { it == "details" })
    }

    @Test
    fun `shows details and changes on while the album is loaded again`() = runTest {
        val photos = open()
        photos.complete()
        stored["p3"] = Photo("p3", "New.jpg")
        val list = CompletableDeferred<Unit>().also { holds["list"] = it }
        photos.page.refresh()
        runCurrent()
        assertEquals("p0 Complete, p1 Complete, p2 Complete", photos.states())
        photos.change("p1") { it.copy(isFavorite = true) }
        list.complete(Unit)
        runCurrent()
        assertEquals("p0 Outdated, p1 Outdated, p2 Outdated, p3 Missing", photos.states())
        assertEquals(listOf("Photo 0.jpg", "Photo 1.jpg", "Photo 2.jpg", ""), photos.state.data?.photos?.map { it.name })
        assertEquals(listOf(null, true, null, null), photos.state.data?.photos?.map { it.isFavorite })
        assertEquals(listOf("album", "list", "details", "album", "list"), asked)
    }

    @Test
    fun `a change starts an older service's answer again, which would undo it`() = runTest {
        album = album(photoList = 0)
        val photos = open()
        val list = CompletableDeferred<Unit>().also { holds["photos"] = it }
        photos.page.refresh()
        runCurrent()
        stored["p1"] = stored.getValue("p1").copy(isFavorite = true)
        photos.change("p1") { it.copy(isFavorite = true) }
        list.complete(Unit)
        runCurrent()
        assertEquals(true, photos.state.data?.photo("p1")?.isFavorite)
    }
}
