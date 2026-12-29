package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.AlbumPerson
import online.iric.galleb.gallery.AlbumPersonPart
import online.iric.galleb.gallery.ChoicesStep
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.SearchChoices
import online.iric.galleb.gallery.SearchQuery
import online.iric.galleb.gallery.SearchStep
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SearchControllerTest {
    /** Has 400 photos, of which every step tells 40. */
    private val asked = mutableListOf<Pair<String, String?>>()
    private var problem: Problem? = null
    private var gate: CompletableDeferred<Unit>? = null
    private var last = 10
    private val api = object : GallerySource by DemoGallery("Demo Admin", "demo.admin@example.com") {
        override suspend fun searchPhotos(query: SearchQuery, cursor: String?): SearchStep {
            asked += query.text to cursor
            gate?.await()
            problem?.let { throw GalleryException(it) }
            val step = cursor?.toInt() ?: 0
            val photos = List(40) { Favorite(Photo("${query.text}-$step-$it", "p.jpg", isFavorite = true), "a", "Alps") }
            return SearchStep(photos, 50, "${step + 1}".takeIf { step + 1 < last })
        }

        override suspend fun searchChoices(albumId: String, cursor: String?): ChoicesStep {
            problem?.let { throw GalleryException(it) }
            val people = listOf(
                AlbumPerson("p1", "Ida", "a"),
                AlbumPerson(
                    "shared", "Nora", "a",
                    listOf(AlbumPersonPart("nora-a", "Nora", "a"), AlbumPersonPart("nora-b", "Mum", "b")),
                ),
            )
            return ChoicesStep(SearchChoices(tags = listOf(if (cursor == null) "Sea" else "Lake"), people = people), "1".takeIf { cursor == null })
        }
    }

    private val SearchController.found get() = state.value.photos.size

    @Test
    fun `waits for a pause while the user types, and searches until there is enough to see`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery(), isNew = true)
        search.type("la")
        advanceTimeBy(200)
        search.type("lake ")
        advanceTimeBy(200)
        assertEquals(0, asked.size)
        advanceUntilIdle()
        assertEquals(listOf("lake" to null, "lake" to "1", "lake" to "2"), asked)
        assertEquals("lake ", search.text)
        assertEquals(120, search.found)
        assertEquals(150, search.state.value.checked)
        assertFalse(search.state.value.isRunning || search.state.value.isComplete)

        search.submit()
        advanceUntilIdle()
        assertEquals(3, asked.size)
        search.more()
        advanceUntilIdle()
        assertEquals(240, search.found)
        search.follow(100, 240)
        search.follow(236, 240)
        advanceUntilIdle()
        assertEquals(360, search.found)
        search.follow(359, 360)
        advanceUntilIdle()
        assertEquals(400, search.found)
        assertTrue(search.state.value.isComplete)
        assertEquals((0 until 10).map { if (it == 0) null else "$it" }, asked.map { it.second })
        search.follow(399, 400)
        assertFalse(search.state.value.isRunning)
    }

    @Test
    fun `keeps the results of the query before until the first answer, and ignores what comes too late`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery("sea"), isNew = true)
        advanceUntilIdle()
        gate = CompletableDeferred()
        search.type("lake")
        // What was typed counts when a filter changes before the pause is over.
        search.change { it.copy(tag = "Fog") }
        runCurrent()
        assertEquals(SearchQuery("lake", tag = "Fog"), search.state.value.query)
        assertEquals("sea-0-0", search.state.value.photos.first().photo.id)
        assertFalse(search.state.value.isCurrent)
        search.type("fog")
        search.submit()
        gate!!.complete(Unit)
        gate = null
        advanceUntilIdle()
        assertTrue(search.state.value.photos.all { it.photo.id.startsWith("fog-") })
        assertEquals(120, search.found)
        search.clear()
        advanceUntilIdle()
        assertEquals(SearchState(), search.state.value)
    }

    @Test
    fun `goes on where it stopped`() = runTest {
        val search = SearchController(this, api)
        problem = Problem.Offline
        search.show(SearchQuery("lake"), isNew = true)
        advanceUntilIdle()
        assertEquals(SearchState(query = SearchQuery("lake"), problem = Problem.Offline), search.state.value)
        problem = null
        search.retry()
        advanceUntilIdle()
        assertEquals(120, search.found)
        problem = Problem.Offline
        search.more()
        advanceUntilIdle()
        assertEquals(Problem.Offline, search.state.value.problem)
        assertEquals(120, search.found)
        search.follow(119, 120)
        problem = null
        asked.clear()
        search.retry()
        advanceUntilIdle()
        assertEquals("3", asked.first().second)
        assertEquals(240, search.found)
    }

    @Test
    fun `a service that repeats itself does not keep the search running`() = runTest {
        val stuck = object : GallerySource by api {
            override suspend fun searchPhotos(query: SearchQuery, cursor: String?) = SearchStep(emptyList(), 5, "same")
        }
        val search = SearchController(this, stuck)
        search.show(SearchQuery("lake"), isNew = true)
        advanceUntilIdle()
        assertEquals(Problem.InvalidResponse, search.state.value.problem)
        assertFalse(search.state.value.isRunning)
    }

    @Test
    fun `keeps the results when the user returns, and renews them quietly after a visit to an album`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery("lake"), isNew = true)
        advanceUntilIdle()
        search.more()
        advanceUntilIdle()
        asked.clear()
        search.show(SearchQuery("lake"), isNew = false)
        advanceUntilIdle()
        assertEquals(0, asked.size)

        search.expectChanges()
        last = 5
        gate = CompletableDeferred()
        search.show(SearchQuery("lake"), isNew = false)
        runCurrent()
        assertTrue(search.state.value.isRunning)
        assertEquals(240, search.found)
        gate!!.complete(Unit)
        advanceUntilIdle()
        assertEquals(200, search.found)
        assertTrue(search.state.value.isComplete)
        assertEquals(5, asked.size)

        search.expectChanges()
        problem = Problem.Offline
        search.show(SearchQuery("lake"), isNew = false)
        advanceUntilIdle()
        assertEquals(200, search.found)
        assertEquals(Problem.Offline, search.state.value.problem)
        problem = null
        asked.clear()
        search.retry()
        advanceUntilIdle()
        assertEquals("lake" to null, asked.first())
        assertEquals(null, search.state.value.problem)
    }

    @Test
    fun `leaves out photos that lost their star once the viewer closes`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery(isFavorite = true), isNew = true)
        advanceUntilIdle()
        val first = search.state.value.photos.first().photo.id
        search.showFavorite(first, false)
        assertEquals(120, search.found)
        assertEquals(false, search.state.value.photos.first().photo.isFavorite)
        search.dropUnstarred()
        assertEquals(119, search.found)
        assertFalse(search.state.value.photos.any { it.photo.id == first })
    }

    @Test
    fun `collects the choices and keeps them when it cannot ask again`() = runTest {
        val search = SearchController(this, api)
        val choices = search.choices("")
        choices.refresh()
        advanceUntilIdle()
        assertEquals(listOf("Lake", "Sea"), choices.state.value.data?.choices?.tags)
        assertEquals(true, choices.state.value.data?.isComplete)
        problem = Problem.Offline
        search.choices("").refresh()
        advanceUntilIdle()
        assertEquals(listOf("Lake", "Sea"), choices.state.value.data?.choices?.tags)
        assertEquals(Problem.Offline, choices.state.value.problem)
    }

    @Test
    fun `another album takes the filter for a person of the album before away`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery("lake", personId = "p1"), isNew = true)
        search.choices("").refresh()
        advanceUntilIdle()
        search.chooseAlbum("a")
        assertEquals(SearchQuery("lake", "a", personId = "p1"), search.state.value.query)
        search.chooseAlbum("")
        assertEquals(SearchQuery("lake", personId = "p1"), search.state.value.query)
        search.chooseAlbum("b")
        assertEquals(SearchQuery("lake", "b"), search.state.value.query)
        advanceUntilIdle()
    }

    @Test
    fun `keeps a connected person selected in another of their albums`() = runTest {
        val search = SearchController(this, api)
        search.show(SearchQuery("lake", "a", personId = "nora-a"), isNew = true)
        search.choices("a").refresh()
        advanceUntilIdle()
        search.chooseAlbum("b")
        assertEquals(SearchQuery("lake", "b", personId = "nora-a"), search.state.value.query)
        advanceUntilIdle()
    }
}
