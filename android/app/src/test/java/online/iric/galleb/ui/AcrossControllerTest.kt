package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Everybody
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Human
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.PersonName
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.UploadFile
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.LEFT
import online.iric.galleb.recognition.Recognized
import online.iric.galleb.recognition.RecognizedFace
import online.iric.galleb.recognition.RecognizedPhoto
import online.iric.galleb.recognition.TestAlbum
import online.iric.galleb.recognition.facesOf
import online.iric.galleb.recognition.testData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AcrossControllerTest {
    /** The album Anna, and albums with one other person each, who all look like her. */
    private class Service(private val demo: TestAlbum, vararg others: String) {
        val albums = listOf("Anna", *others)
        val usable = albums.toMutableSet()
        val reads = mutableListOf<String>()
        var asked = 0
        var failing = ""
        var wait: CompletableDeferred<Unit>? = null

        val faces: PhotoFaces = object : PhotoFaces by demo.demo.faces {
            override suspend fun everybody(): Everybody {
                asked++
                if (failing == "everybody") throw GalleryException(Problem.Offline)
                return Everybody(albums.map { Human(listOf(it), listOf(HumanPerson(it, it, "person $it", it, 1))) })
            }
        }
        val recognition: FaceRecognition = object : FaceRecognition by demo.recognition {
            override suspend fun read(albumId: String): Recognized {
                reads += albumId
                wait?.await()
                if (albumId == failing) throw GalleryException(Problem.Offline)
                val face = RecognizedFace("face $albumId", LEFT, testData(1), "person $albumId")
                return Recognized(listOf(RecognizedPhoto("photo $albumId", 0, listOf(face))), listOf(PersonName("person $albumId", albumId)))
            }
        }
    }

    private fun TestScope.across(service: Service): AcrossController {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val known = KnownFaces(this, service.recognition, "Anna", dispatcher)
        val others = OtherAlbums(this, service.faces, service.recognition, { service.usable.toSet() }, { 0 })
        this@AcrossControllerTest.others = others
        known.load()
        return AcrossController(this, service.faces, "Anna", others, known, { "Anna" in service.usable }, dispatcher)
    }

    private lateinit var others: OtherAlbums

    private val AcrossController.asked get() = questions.map { it.other.main.name }

    @Test
    fun `faces of other albums are read once, and only where recognition is on and the user may tag`() = runTest {
        val service = Service(TestAlbum(), "mum", "Ann", "secret")
        service.usable -= "secret"
        val across = across(service)
        across.load()
        across.load()
        advanceUntilIdle()
        assertEquals("one question at a time about the same person", listOf("mum"), across.asked)
        across.load()
        advanceUntilIdle()
        assertEquals(listOf("Ann", "Anna", "mum") to 1, service.reads.sorted() to service.asked)
        across.load(isFresh = true)
        advanceUntilIdle()
        assertEquals("a new question about people does not read all faces again", 3 to 2, service.reads.size to service.asked)

        service.usable -= "mum"
        across.compare()
        assertEquals("an album that turned recognition off is left out at once", listOf("Ann"), across.asked)
    }

    @Test
    fun `a question for later does not come back until the user signs in again`() = runTest {
        val across = across(Service(TestAlbum(), "mum"))
        across.load()
        advanceUntilIdle()
        across.answer(across.questions.single(), Reply.Later)
        advanceUntilIdle()
        assertEquals(emptyList<String>() to Reply.Later, across.asked to across.answer?.reply)
        others.forget()
        across.load()
        advanceUntilIdle()
        assertNotNull(others.everybody)
        assertEquals(emptyList<String>(), across.asked)
    }

    @Test
    fun `without an answer about other albums there are fewer questions, and answers that are too old do not count`() = runTest {
        val service = Service(TestAlbum(), "mum", "Ann")
        service.failing = "mum"
        val across = across(service)
        across.load()
        advanceUntilIdle()
        assertEquals(listOf("Ann"), across.asked)
        service.failing = "everybody"
        across.load(isFresh = true)
        advanceUntilIdle()
        assertEquals(emptyList<String>(), across.asked)

        service.failing = ""
        service.wait = CompletableDeferred()
        others.forget()
        across.load()
        testScheduler.runCurrent()
        others.forget()
        service.wait?.complete(Unit)
        advanceUntilIdle()
        assertNull(others.everybody)
        assertEquals(emptyList<String>(), across.asked)
    }

    /** Two real albums of the demo with the same two faces: named in the other one, but not here. */
    private class TwoAlbums(scope: TestScope, dispatcher: CoroutineDispatcher) {
        val album = TestAlbum(listOf(1, 2), listOf(1))
        val recognition = RecognitionController(
            scope, album.recognition, album.id, dispatcher, onChange = {}, connect = { id, other -> album.demo.faces.join(album.id, id, other) },
        )
        lateinit var other: String
        val others = OtherAlbums(scope, album.demo.faces, album.recognition, { setOf(album.id, other) })
        val across = AcrossController(scope, album.demo.faces, album.id, others, recognition.known, { true }, dispatcher)

        suspend fun start() {
            album.scan()
            other = album.add("Second")
            album.recognition.switch(other, true)
            val photo = album.demo.addPhoto(other, "batch", 0, UploadFile("other.jpg", byteArrayOf(1, 2))) {}.id
            album.recognition.save(other, photo, facesOf(byteArrayOf(1, 2)))
            val faces = album.recognition.read(other).photos.single().faces
            listOf("mum", "Ida").zip(faces) { name, face -> album.recognition.name(other, name, listOf(FaceKey(photo, face.id))) }
            recognition.refresh()
        }

        suspend fun suggested() = recognition.known.bundles(album.demo.photos(album.id)).suggested
    }

    @Test
    fun `an unnamed face is suggested to be somebody of another album, and only a yes connects them`() = runTest {
        val albums = TwoAlbums(this, StandardTestDispatcher(testScheduler))
        albums.start()
        albums.across.load()
        advanceUntilIdle()
        val (mum, ida) = albums.suggested()
        assertEquals(listOf("mum", 2, "Second"), listOf(mum.person?.name, mum.faces.size, mum.from?.albumTitle))
        assertEquals("Ida", ida.person?.name)

        albums.recognition.name(mum.faces, "mum", mum.from?.place)
        advanceUntilIdle()
        assertNull(albums.recognition.answer?.notConnected)
        val here = albums.album.demo.faces.people(albums.album.id).single()
        val connected = albums.album.demo.faces.person(albums.album.id, here.id).connected
        assertEquals(setOf(albums.album.id, albums.other), connected?.people?.map { it.albumId }?.toSet())

        albums.recognition.reject(ida.faces, ida.person!!)
        advanceUntilIdle()
        assertNull(albums.recognition.problem)
        assertTrue(albums.suggested().isEmpty())
        // The gallery keeps the answer for all devices.
        assertTrue(ida.person.id in albums.album.recognition.read(albums.album.id).photos.flatMap { it.faces }.flatMap { it.rejected })
    }

    @Test
    fun `two people are connected or remembered as different, and a problem is told`() = runTest {
        val albums = TwoAlbums(this, StandardTestDispatcher(testScheduler))
        albums.start()
        albums.album.recognition.name(albums.album.id, "Anna", listOf(albums.album.face(1)))
        albums.across.load()
        advanceUntilIdle()
        val question = albums.across.questions.single()
        assertEquals("Anna" to "mum", question.here(albums.album.id).name to question.other.main.name)

        albums.across.answer(question, Reply.No)
        advanceUntilIdle()
        assertNull(albums.across.answer?.problem)
        assertEquals(emptyList<Any>(), albums.across.questions)
        assertEquals(1, albums.album.demo.faces.everybody().different.size)

        val gone = question.copy(other = question.other.copy(people = listOf(question.other.main.copy(id = "gone"))))
        albums.across.answer(gone, Reply.Yes)
        advanceUntilIdle()
        assertNotNull(albums.across.answer?.problem)
        albums.across.answer(question, Reply.Yes)
        advanceUntilIdle()
        assertNull(albums.across.answer?.problem)
        assertEquals("Somebody can change their mind", 0, albums.album.demo.faces.everybody().different.size)
    }
}
