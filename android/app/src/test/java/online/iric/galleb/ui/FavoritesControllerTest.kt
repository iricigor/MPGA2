package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FavoritesControllerTest {
    private val photo = Photo("p", "p.jpg", isFavorite = true)
    private val calls = mutableListOf<Boolean>()
    private var answer = CompletableDeferred<Problem?>()
    private val api = object : GallerySource by DemoGallery("Demo Admin", "demo.admin@example.com") {
        override suspend fun setFavorite(albumId: String, photoId: String, isFavorite: Boolean) {
            calls += isFavorite
            answer.await()?.let { throw GalleryException(it) }
        }

        override suspend fun favorites() = listOf(Favorite(photo, "a", "Alps"))
    }

    @Test
    fun `changes the star at once, and back when the gallery service refuses`() = runTest {
        val favorites = FavoritesController(this, api)
        favorites.list.refresh()
        advanceUntilIdle()
        var done = 0
        fun mark(isFavorite: Boolean) = favorites.mark("a", photo, isFavorite) { done++ }

        mark(false)
        assertEquals(false, favorites.state.value.isFavorite(photo))
        advanceUntilIdle()
        mark(true)
        answer.complete(Problem.Offline)
        advanceUntilIdle()
        assertEquals(FavoritesState(problem = Problem.Offline), favorites.state.value)
        assertEquals(true, favorites.state.value.isFavorite(photo))
        assertEquals(listOf(true), favorites.list.state.value.data?.map { it.photo.isFavorite })

        answer = CompletableDeferred(null as Problem?)
        mark(false)
        advanceUntilIdle()
        assertEquals(FavoritesState(), favorites.state.value)
        assertEquals(listOf(false), favorites.list.state.value.data?.map { it.photo.isFavorite })
        assertEquals(listOf(false, false), calls)
        assertEquals(1, done)
        assertNull(favorites.state.value.isFavorite(photo.copy(isFavorite = null)))
        favorites.dropRemoved()
        assertEquals(emptyList<Favorite>(), favorites.list.state.value.data)
    }
}
