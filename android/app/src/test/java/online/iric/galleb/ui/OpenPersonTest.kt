package online.iric.galleb.ui

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okio.Buffer
import okio.BufferedSource
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Connected
import online.iric.galleb.gallery.ConnectedPerson
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.DetailedPhoto
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoLink
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class OpenPersonTest {
    /** Somebody is in all photos of three albums. The first album is open. */
    private val stored = listOf("a", "b", "c").associateWith { album -> MutableList(2) { Photo("$album$it", "Photo $album$it.jpg") } }
    private val person = stored.map { (album, photos) ->
        ConnectedPerson(album, "Album $album", "p", "Ann", photos.size, photoIds = photos.map { it.id })
    }.let { Person("p", "Ann", 2, photoIds = it.first().photoIds, connected = Connected("Ann", 6, people = it)) }
    private var photoList = 50

    private val asked = mutableListOf<String>()
    private val failures = mutableMapOf<String, Problem>()

    private fun <T> answer(request: String, value: T): T {
        asked += request
        failures[request]?.let { throw GalleryException(it) }
        return value
    }

    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com")
    private val api = object : GallerySource by demo {
        override val faces = object : PhotoFaces by demo.faces {
            override suspend fun person(albumId: String, personId: String) = answer("person", person)
        }

        override suspend fun album(id: String) = answer("album $id", albumOf(id))
        override suspend fun photos(albumId: String) = answer("photos $albumId", stored.getValue(albumId).toList())
        override suspend fun photoList(albumId: String) =
            answer("list $albumId", stored.getValue(albumId).map { Photo(it.id, "", details = DetailsState.Missing) })

        override suspend fun detailedPhotos(albumId: String, photoIds: List<String>) =
            answer("details $albumId", stored.getValue(albumId).filter { it.id in photoIds }.map { DetailedPhoto(it, null) })
    }

    private fun albumOf(id: String) = Album(id, "Album $id", AlbumDetails(Role.Reader, "", "", null, 2, null, photoList = photoList))

    private fun TestScope.open(): AlbumPhotos {
        val reader = object : PhotoReader {
            override suspend fun read(image: PhotoImage): BufferedSource = Buffer()
            override fun keep(image: PhotoImage, link: PhotoLink) = Unit
        }
        return AlbumPhotos(backgroundScope, api, "a", null, PatientReader(reader, StandardTestDispatcher(testScheduler))).also {
            it.page.refresh()
            runCurrent()
            it.person("p").page.refresh()
            runCurrent()
        }
    }

    private val AlbumPhotos.shown get() = person("p").page.state.value
    private fun AlbumPhotos.elsewhere() =
        shown.data?.others?.mapValues { (_, album) -> album.photos.orEmpty().joinToString { "${it.id} ${it.details}" } }

    @Test
    fun `completes the photos of all albums that are near`() = runTest {
        val photos = open()
        assertEquals(mapOf("b" to "b0 Missing, b1 Missing", "c" to "c0 Missing, c1 Missing"), photos.elsewhere())

        asked.clear()
        photos.nearby.near(listOf("a1", "b0"), listOf("a0", "a1", "b0", "b1", "c0"))
        runCurrent()
        assertEquals(listOf("details a", "details b", "details c"), asked.sorted())
        assertEquals(mapOf("b" to "b0 Complete, b1 Complete", "c" to "c0 Complete, c1 Missing"), photos.elsewhere())
        assertEquals("Photo a1.jpg", photos.page.state.value.data?.photo("a1")?.name)
    }

    @Test
    fun `leaves out an album that can't be loaded`() = runTest {
        failures["album b"] = Problem.Offline
        val photos = open()
        assertEquals(mapOf("c" to "c0 Missing, c1 Missing"), photos.elsewhere())
        assertEquals(null, photos.shown.problem)

        failures.clear()
        failures["list c"] = Problem.Failed(404, "Gone.")
        photos.reloadPerson()
        runCurrent()
        assertEquals(mapOf("b" to "b0 Missing, b1 Missing"), photos.elsewhere())

        failures["person"] = Problem.Failed(404, "Gone.")
        photos.reloadPerson()
        runCurrent()
        assertEquals(Problem.Failed(404, "Gone."), photos.shown.problem)
    }

    @Test
    fun `keeps details and changes when the person is loaded again`() = runTest {
        val photos = open()
        photos.person("p").complete(listOf("a0", "b0"))
        photos.change("b0") { it.copy(isFavorite = true) }
        photos.reloadPerson()
        runCurrent()
        assertEquals("b0 Outdated, b1 Missing", photos.elsewhere()?.get("b"))
        assertEquals(listOf("Photo b0.jpg" to true, "" to null), photos.shown.data?.others?.get("b")?.photos?.map { it.name to it.isFavorite })
        assertEquals("details b", asked.single { it.startsWith("details") })
    }

    @Test
    fun `a photo that is gone leaves the page`() = runTest {
        val photos = open()
        stored.getValue("b").removeAt(0)
        photos.person("p").complete(listOf("b0", "b1"))
        assertEquals("b1 Complete", photos.elsewhere()?.get("b"))
        assertEquals(1, photos.shown.data?.others?.get("b")?.album?.details?.photoCount)
    }

    @Test
    fun `gets whole photos from an older service`() = runTest {
        photoList = 0
        val photos = open()
        photos.nearby.near(listOf("a0", "b0"), listOf("a0", "b0"))
        runCurrent()
        assertEquals(mapOf("b" to "b0 Complete, b1 Complete", "c" to "c0 Complete, c1 Complete"), photos.elsewhere())
        assertEquals(listOf("album a", "album b", "album c", "person", "photos a", "photos b", "photos c"), asked.sorted())
    }

    @Test
    fun `the viewer goes on with the photos that are left`() = runTest {
        val photos = listOf("a0", "a1", "b0", "b1").map { Favorite(Photo(it, ""), it.take(1), "Album") }
        val found = PhotosElsewhere(photos, emptyMap(), open().person("p"))
        fun page(album: String, vararg ids: String) = AlbumPage(albumOf(album), ids.map { Photo(it, "") })
        fun left(home: AlbumPage, others: Map<String, AlbumPage>) = found.left(home, others).map { it.id }
        assertEquals(listOf("a1", "b1"), left(page("a", "a1"), mapOf("b" to page("b", "b1"))))
        // An album that isn't loaded tells nothing about its photos.
        assertEquals(listOf("a0", "a1", "b0", "b1"), left(AlbumPage(albumOf("a"), null), emptyMap()))
    }
}
