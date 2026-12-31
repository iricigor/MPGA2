package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PersonName
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.Problem
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.LEFT
import online.iric.galleb.recognition.LEFT_IN_QUARTER
import online.iric.galleb.recognition.QUARTER
import online.iric.galleb.recognition.RECOGNITION_OFF
import online.iric.galleb.recognition.RIGHT
import online.iric.galleb.recognition.TestAlbum
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecognitionControllerTest {
    private val changed = mutableListOf<Album>()
    private var timesTurnedOff = 0

    private fun TestScope.controller(album: TestAlbum, api: FaceRecognition = album.recognition) =
        RecognitionController(this, api, album.id, StandardTestDispatcher(testScheduler), { timesTurnedOff++ }, changed::add)

    private suspend fun RecognitionController.bundles(album: TestAlbum): FaceBundles {
        val photos = album.demo.photos(album.id)
        known.group(photos)
        return known.bundles(photos)
    }

    private fun FaceBundle.photos(album: TestAlbum) = faces.map { album.photos.indexOf(it.key.photoId) }

    @Test
    fun `groups faces, names a group and answers its suggestions`() = runTest {
        val album = TestAlbum(listOf(1), listOf(1, 2), listOf(1), listOf(3)).apply { scan() }
        val recognition = controller(album)
        recognition.refresh()
        assertFalse(recognition.known.isLoaded)
        advanceUntilIdle()
        assertEquals(emptySet<String>(), recognition.pending)
        val first = recognition.bundles(album)
        assertTrue(first.suggested.isEmpty())
        assertEquals(listOf(listOf(0, 1, 2)), first.unnamed.map { it.photos(album) })
        assertEquals(listOf(listOf(1), listOf(3)), first.once.map { it.photos(album) })

        // The user takes out one of the faces.
        val group = first.unnamed.single()
        recognition.open(group)
        recognition.name(group.faces.dropLast(1), "Nora")
        assertTrue(recognition.isSaving)
        recognition.closeReview()
        assertEquals("Nothing closes while it is saved", group, recognition.review)
        advanceUntilIdle()
        assertNull(recognition.review)
        assertEquals(listOf("Nora", 2, emptyMap<String, Int>()), recognition.answer?.run { listOf(name, done, skipped) })
        assertEquals(1, changed.size)

        val (guess) = recognition.bundles(album).suggested
        assertEquals("Nora" to listOf(2), guess.person?.name to guess.photos(album))
        recognition.reject(guess.faces, guess.person!!)
        // It disappears at once, before the guesses are calculated again.
        advanceUntilIdle()
        assertEquals(false, recognition.answer?.isNamed)
        val last = recognition.bundles(album)
        assertTrue(last.suggested.isEmpty())
        assertEquals(listOf(listOf(1), listOf(2), listOf(3)), last.once.map { it.photos(album) }.sortedBy { it.single() })
        assertEquals(listOf(listOf("Nora"), listOf("Nora", "-"), listOf("- (Nora)"), listOf("-")), album.names())
    }

    @Test
    fun `names given by hand stay, and the faces are loaded again`() = runTest {
        val album = TestAlbum(listOf(1), listOf(1)).apply { scan() }
        val recognition = controller(album)
        recognition.refresh()
        advanceUntilIdle()
        val group = recognition.bundles(album).unnamed.single()
        album.demo.faces.addTag(album.id, album.photos[0], "Ida", LEFT, "drawn")
        recognition.name(group.faces, "Nora")
        advanceUntilIdle()
        assertEquals(1 to mapOf(FaceRecognition.TAKEN to 1), recognition.answer?.run { done to skipped })
        assertEquals(listOf(listOf("Ida"), listOf("Nora")), album.names())
        assertTrue(album.photos.all { recognition.known.openIn(it, 0).isEmpty() })
    }

    @Test
    fun `naming faces can connect the person, and the name stays when that is refused`() = runTest {
        val album = TestAlbum(listOf(1), listOf(2)).apply { scan() }
        val joins = mutableListOf<Pair<String, PersonPlace>>()
        val refused = Problem.Failed(403, "No", "connect_refused")
        val recognition = RecognitionController(
            this, album.recognition, album.id, StandardTestDispatcher(testScheduler), onChange = changed::add,
            connect = { personId, other ->
                joins += personId to other
                if (other.albumId == "closed") throw GalleryException(refused)
            },
        )
        recognition.refresh()
        advanceUntilIdle()
        val (first, second) = recognition.bundles(album).once.sortedBy { it.photos(album).single() }
        recognition.name(first.faces, "Nora", PersonPlace("open", "nora"))
        advanceUntilIdle()
        assertEquals("Nora" to null, recognition.answer?.run { name to notConnected })
        recognition.name(second.faces, "Ida", PersonPlace("closed", "ida"))
        advanceUntilIdle()
        assertEquals("Ida" to refused, recognition.answer?.run { name to notConnected })
        assertNull(recognition.problem)
        assertEquals(listOf(listOf("Nora"), listOf("Ida")), album.names())
        val ids = album.demo.faces.people(album.id).associate { it.name to it.id }
        assertEquals(listOf(ids["Nora"] to PersonPlace("open", "nora"), ids["Ida"] to PersonPlace("closed", "ida")), joins)
    }

    @Test
    fun `what the user does while the faces are loading is not lost`() = runTest {
        val album = TestAlbum(listOf(1), listOf(1), listOf(1)).apply { scan() }
        var gate = CompletableDeferred(Unit)
        val slow = object : FaceRecognition by album.recognition {
            // The answer is older than what happens until it arrives.
            override suspend fun read(albumId: String) = album.recognition.read(albumId).also { gate.await() }
        }
        val recognition = controller(album, slow)
        recognition.refresh()
        advanceUntilIdle()
        val (a, b, c) = recognition.bundles(album).unnamed.single().faces
        gate = CompletableDeferred()
        recognition.refresh()
        advanceUntilIdle()
        recognition.name(listOf(a), "Nora")
        advanceUntilIdle()
        val nora = album.demo.faces.people(album.id).single()
        recognition.reject(listOf(b), PersonName(nora.id, nora.name))
        advanceUntilIdle()
        val tags = album.demo.faces.addTag(album.id, c.key.photoId, "Luka", LEFT, "drawn").tags
        recognition.known.tagged(c.key.photoId, 0, tags)
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf(b.key.id), album.photos.flatMap { recognition.known.openIn(it, 0) }.map { it.key.id })
        // Not Nora, but the other person with a similar face.
        assertEquals("Luka", recognition.known.openIn(b.key.photoId, 0).single().person?.name)
    }

    @Test
    fun `notices that recognition was turned off`() = runTest {
        val album = TestAlbum(listOf(1)).apply { scan() }
        val recognition = controller(album)
        recognition.refresh()
        advanceUntilIdle()
        assertTrue(recognition.known.isLoaded)
        album.recognition.switch(album.id, false)
        recognition.refresh()
        advanceUntilIdle()
        assertEquals(1, timesTurnedOff)
        assertFalse(recognition.known.isLoaded)
        assertNull(recognition.pending)
        assertEquals(RECOGNITION_OFF, (recognition.loadProblem as? Problem.Failed)?.code)
    }

    @Test
    fun `faces of an edited photo are where the picture shows them`() = runTest {
        val album = TestAlbum(listOf(1, 2), listOf(1, 2)).apply { scan() }
        val (a, b) = album.photos
        val recognition = controller(album)
        recognition.refresh()
        advanceUntilIdle()
        val (left, right) = recognition.known.openIn(a, 0)
        recognition.name(listOf(left), "Nora")
        advanceUntilIdle()
        recognition.name(listOf(right), "Ida")
        advanceUntilIdle()
        assertEquals(listOf("Nora" to LEFT, "Ida" to RIGHT), recognition.known.openIn(b, 0).map { it.person?.name to it.area })

        // The places that are known belong to the photo before the edit.
        album.demo.editPhoto(album.id, b, QUARTER, 0)
        assertEquals(emptyList<OpenFace>(), recognition.known.openIn(b, 1))
        recognition.known.visit(b, 1)
        advanceUntilIdle()
        assertEquals(emptyList<String>(), album.recognition.pending(album.id).photoIds)
        val shown = recognition.known.openIn(b, 1).single()
        assertEquals("Nora" to LEFT_IN_QUARTER, shown.person?.name to shown.area)
        assertEquals(1, recognition.bundles(album).suggested.size)
        recognition.name(listOf(shown), "Nora")
        advanceUntilIdle()
        album.recognition.name(album.id, "Ida", listOf(album.face(1, 1)))
        assertEquals(
            listOf("Nora" to LEFT_IN_QUARTER, "Ida" to null),
            album.demo.faces.tags(album.id, b).map { it.person.name to it.area },
        )

        album.demo.editPhoto(album.id, b, null, 1)
        assertEquals(listOf("Nora" to LEFT, "Ida" to RIGHT), album.demo.faces.tags(album.id, b).map { it.person.name to it.area })
        val reverted = album.recognition.read(album.id).photos.first { it.photoId == b }
        assertEquals(listOf(LEFT, RIGHT), reverted.faces.map { it.area })
        assertEquals(listOf(listOf("Nora", "Ida"), listOf("Nora", "Ida")), album.names())
    }
}
