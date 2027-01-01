package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.PendingScans
import online.iric.galleb.recognition.RECOGNITION_OFF
import online.iric.galleb.recognition.TestAlbum
import online.iric.galleb.recognition.facesOf
import online.iric.galleb.recognition.suggestPeople
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** The demo follows the same rules as the gallery service, whose own tests are in tests/recognition-api.test.ts. */
class DemoRecognitionTest {
    private fun failure(call: suspend () -> Unit) =
        assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem as Problem.Failed

    private suspend fun TestAlbum.people() = demo.faces.people(id).associate { it.name to it.photoCount }
    private suspend fun TestAlbum.person(name: String) = demo.faces.people(id).first { it.name == name }.id

    @Test
    fun `an album has face data only while recognition is on`() = runBlocking<Unit> {
        val album = TestAlbum(listOf(1, 2), listOf(1), isOn = false)
        assertEquals(false, album.demo.album(album.id).details?.recognition?.on)
        assertEquals(RECOGNITION_OFF, failure { album.recognition.read(album.id) }.code)
        assertEquals(RECOGNITION_OFF, failure { album.scan() }.code)
        assertEquals(true, album.recognition.switch(album.id, true).album.details?.recognition?.on)
        assertEquals(PendingScans(album.photos, canScan = true), album.recognition.pending(album.id))
        album.scan()
        assertEquals(PendingScans(emptyList(), canScan = true), album.recognition.pending(album.id))
        // Another device was slower.
        album.recognition.save(album.id, album.photos[1], emptyList())
        assertEquals(listOf(listOf("-", "-"), listOf("-")), album.names())

        // Somebody drew a box around the left face.
        album.demo.faces.addTag(album.id, album.photos[0], "Nora", FaceArea(0.08, 0.18, 0.24, 0.34), "drawn")
        assertEquals(listOf(listOf("Nora", "-"), listOf("-")), album.names())
        val all = listOf(album.face(0, 0), album.face(0, 1), album.face(1))
        val result = album.recognition.name(album.id, "Luka", all)
        assertEquals(all.drop(1), result.done)
        assertEquals(FaceRecognition.TAKEN, result.skipped.single().reason)
        assertEquals("Luka", result.person?.name)
        assertEquals(mapOf("Luka" to 2, "Nora" to 1), album.people())

        // Other albums have nothing to do with it.
        val other = album.add("Second")
        assertEquals(false, album.demo.album(other).details?.recognition?.on)
        album.recognition.switch(other, true)
        assertEquals(0, album.recognition.read(other).run { photos.size + people.size })
        assertEquals(FaceRecognition.GONE, album.recognition.reject(other, "x", all.take(1)).skipped.single().reason)

        album.recognition.switch(album.id, false)
        assertEquals(mapOf("Luka" to 2, "Nora" to 1), album.people())
        album.recognition.switch(album.id, true)
        assertEquals(emptyList<List<String>>(), album.names())
        assertEquals(album.photos, album.recognition.pending(album.id).photoIds)
    }

    @Test
    fun `a rejected or corrected name does not come back`() = runBlocking {
        val album = TestAlbum(listOf(1), listOf(1), listOf(1)).apply { scan() }
        val (a, b, c) = List(3) { album.face(it) }
        album.recognition.name(album.id, "Nora", listOf(a))
        album.recognition.name(album.id, "Ida", listOf(c))
        val nora = album.person("Nora")
        album.recognition.reject(album.id, nora, listOf(b))
        assertEquals(listOf(listOf("Nora"), listOf("- (Nora)"), listOf("Ida")), album.names())
        assertEquals(mapOf(b.id to album.person("Ida")), suggestPeople(album.recognition.read(album.id).photos))

        val tag = album.demo.faces.tags(album.id, c.photoId).single()
        album.demo.faces.changeTag(album.id, c.photoId, tag.id, "Luka", null)
        assertEquals("The old name is rejected, and nobody has it any more", listOf("Luka (-)"), album.names()[2])
        album.demo.faces.merge(album.id, nora, album.person("Luka"))
        assertEquals("- (-) (Luka)", album.names()[1].single())
        assertEquals(emptyMap<String, String>(), suggestPeople(album.recognition.read(album.id).photos))
    }

    @Test
    fun `face data goes away with its person or photo`() = runBlocking {
        val album = TestAlbum(listOf(1), listOf(1), listOf(1)).apply { scan() }
        val (a, b, c) = album.photos
        album.recognition.name(album.id, "Luka", listOf(album.face(0), album.face(2)))
        album.demo.faces.remove(album.id, album.person("Luka"))
        assertEquals(listOf(a to 0, b to 1, c to 0), album.recognition.read(album.id).photos.map { it.photoId to it.faces.size })

        val other = album.add("Second")
        album.recognition.switch(other, true)
        album.demo.movePhotos(album.id, listOf(b), other)
        assertEquals(listOf(a, c), album.recognition.read(album.id).photos.map { it.photoId })
        assertEquals(0, album.recognition.read(other).photos.size)
        assertEquals(album.demo.photos(other).map { it.id }, album.recognition.pending(other).photoIds)

        album.demo.deletePhoto(album.id, a)
        assertEquals(listOf(c), album.recognition.read(album.id).photos.map { it.photoId })
        assertEquals(404, failure { album.recognition.save(album.id, a, facesOf(byteArrayOf(1))) }.status)
        album.demo.restorePhoto(album.id, a)
        assertEquals(listOf(a, c), album.recognition.read(album.id).photos.map { it.photoId })
        assertEquals(FaceRecognition.GONE, album.recognition.name(album.id, "Nora", listOf(FaceKey(b, "x"))).skipped.single().reason)
    }
}
