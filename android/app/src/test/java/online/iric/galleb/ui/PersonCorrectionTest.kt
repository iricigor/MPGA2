package online.iric.galleb.ui

import java.lang.reflect.Proxy
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.ConnectedPerson
import online.iric.galleb.gallery.Correction
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.NewName
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class PersonCorrectionTest {
    private data class Request(val albumId: String, val personId: String, val photoIds: List<String>, val to: NewName?)

    private val requests = mutableListOf<Request>()

    private fun faces(answer: (Request) -> List<Correction> = { it.photoIds.map(::changed) }): PhotoFaces {
        val unused = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(PhotoFaces::class.java)) { _, method, _ -> error(method.name) }
        return object : PhotoFaces by unused as PhotoFaces {
            override suspend fun correct(albumId: String, personId: String, photoIds: List<String>, to: NewName?) =
                Request(albumId, personId, photoIds, to).let {
                    requests += it
                    answer(it)
                }
        }
    }

    private fun changed(photoId: String) = Correction(photoId, "changed")

    private fun part(albumId: String, photoIds: List<String>, mayChange: Boolean = true) =
        ConnectedPerson(albumId, "Album $albumId", "nora-$albumId", "Nora", photoIds.size, photoIds = photoIds, mayChange = mayChange)

    @Test
    fun `corrects every album in parts that the server accepts`() = runTest {
        val many = List(51) { "a$it" }
        val parts = listOf(part("a", many), part("b", listOf("b0", "b1")), part("c", listOf("c0")))
        val result = correctPhotos(faces(), parts, many.toSet() + "b1", null)
        assertEquals(
            listOf(
                Request("a", "nora-a", many.take(50), null),
                Request("a", "nora-a", many.drop(50), null),
                Request("b", "nora-b", listOf("b1"), null),
            ),
            requests,
        )
        assertEquals(many.toSet() + "b1", result.changed)
        assertTrue(result.left.isEmpty())
        assertEquals("The page moves on to an album that still has photos", "b", result.next?.albumId)
    }

    @Test
    fun `connects the chosen person everywhere but in their own album`() = runTest {
        val mia = NewName("Mia", PersonPlace("b", "mia"))
        val result = correctPhotos(faces(), listOf(part("a", listOf("a0")), part("b", listOf("b0"))), setOf("a0", "b0"), mia)
        assertEquals(listOf(mia, NewName("Mia")), requests.map { it.to })
        assertNull(result.next)
    }

    @Test
    fun `tells why photos did not change`() = runTest {
        val offline = GalleryException(Problem.Offline)
        val faces = faces { request ->
            if (request.albumId == "c") throw offline
            listOf(
                changed("a0"), Correction("a1", "skipped", "untagged"), Correction("a2", "skipped", "gone"),
                Correction("a3", "skipped", "something new"),
            )
        }
        val parts = listOf(
            part("a", listOf("a0", "a1", "a2", "a3")), part("b", listOf("b0", "b1"), mayChange = false), part("c", listOf("c0")),
        )
        val result = correctPhotos(faces, parts, parts.flatMap { it.photoIds }.toSet(), null)
        assertEquals("Albums without the right are not even asked", listOf("a", "c"), requests.map { it.albumId })
        assertEquals(setOf("a0"), result.changed)
        assertEquals(
            mapOf(
                NotCorrected.Untagged to 1, NotCorrected.Gone to 1, NotCorrected.Impossible to 1,
                NotCorrected.Forbidden("Album b") to 2, NotCorrected.Failed(Problem.Offline) to 1,
            ),
            result.left,
        )
    }

    @Test
    fun `keeps what was done before a problem, and fails when nothing was`() = runTest {
        val many = List(60) { "a$it" }
        val second = faces { if (requests.size == 2) throw GalleryException(Problem.Offline) else it.photoIds.map(::changed) }
        val result = correctPhotos(second, listOf(part("a", many)), many.toSet(), null)
        assertEquals(50 to mapOf<NotCorrected, Int>(NotCorrected.Failed(Problem.Offline) to 10), result.changed.size to result.left)

        try {
            correctPhotos(faces { throw GalleryException(Problem.Offline) }, listOf(part("a", many)), many.toSet(), null)
            fail("Nothing changed")
        } catch (e: GalleryException) {
            assertEquals(Problem.Offline, e.problem)
        }
    }
}
