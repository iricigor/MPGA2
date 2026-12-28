package online.iric.galleb.gallery

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.Collections
import java.util.zip.ZipFile
import kotlin.random.Random
import kotlinx.coroutines.runBlocking
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhotoZipTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val files = mutableMapOf<String, ByteArray>()
    private val requests = Collections.synchronizedList(mutableListOf<PhotoImage>())
    private var answer: (PhotoImage) -> ByteArray = { files.getValue(it.photoId) }
    private val zip = PhotoZip("album", PhotoReader { image ->
        requests += image
        Buffer().write(answer(image))
    }, pauses = listOf(0, 0))

    @Test
    fun `packs unchanged originals under distinct names`() = runBlocking {
        val photos = List(130) { photo("p$it", if (it % 10 == 0) "Šetnja.jpg" else "IMG_$it.jpg", Random(it).nextBytes(500 + it)) }
        val target = folder.newFile()
        val progress = mutableListOf<ZipProgress>()
        val result = target.outputStream().use { zip.write(photos, it, onProgress = progress::add) }

        assertEquals(ZipResult(saved = 130, gone = 0, failed = emptyList()), result)
        assertTrue(requests.all { it.albumId == "album" && it.variant == PhotoVariant.Original })
        val expected = photos.map(Photo::name).let(::distinctNames).zip(photos).toMap()
        assertTrue("Šetnja (13).jpg" in expected)
        read(target).let { actual ->
            assertEquals(expected.keys, actual.keys)
            expected.forEach { (name, photo) -> assertArrayEquals(name, files[photo.id], actual[name]) }
        }
        val total = files.values.sumOf { it.size.toLong() }
        assertEquals(ZipProgress(0, 130, 0, total), progress.first())
        assertEquals(ZipProgress(130, 130, total, total), progress.last())
    }

    @Test
    fun `dates the files by when the photos were taken`() = runBlocking {
        val photo = photo("p", "p.jpg").copy(captured = "2020-02-03 04:05", uploadedAt = "2026-01-01T10:00:00Z")
        val target = folder.newFile()
        target.outputStream().use { zip.write(listOf(photo), it) }
        ZipFile(target).use { file ->
            assertEquals("2020-02-03T04:05", file.getEntry("p.jpg").timeLocal.toString())
        }
        assertEquals("2026-01-01T10:00:00Z", fileTime(photo.copy(captured = "2020-99-03")).toString())
    }

    @Test
    fun `tries again, and completes the ZIP without the photos that cannot be read`() = runBlocking {
        val photos = listOf("fine", "slow", "gone", "cut", "broken").map { photo(it, "$it.jpg", byteArrayOf(1, 2, 3)) }
        answer = { image ->
            val attempt = requests.count { it == image }
            when (image.photoId) {
                "slow" -> if (attempt < 3) throw IOException("Timeout") else files.getValue("slow")
                "gone" -> throw GalleryException(Problem.Failed(404, "No longer exists."))
                "cut" -> byteArrayOf(1, 2)
                "broken" -> throw GalleryException(Problem.Failed(400, "Broken."))
                else -> files.getValue(image.photoId)
            }
        }
        val target = folder.newFile()
        val result = target.outputStream().use { zip.write(photos, it) }
        assertEquals(setOf("fine.jpg", "slow.jpg"), read(target).keys)
        assertEquals(listOf(2, 1), listOf(result.saved, result.gone))
        assertEquals(listOf("cut", "broken"), result.failed.map(Photo::id))
        assertEquals(mapOf("fine" to 1, "slow" to 3, "gone" to 1, "cut" to 3, "broken" to 1), requests.groupingBy { it.photoId }.eachCount())
    }

    @Test
    fun `recognizes a file that is not the one that was added`() = runBlocking {
        val photo = photo("p", "p.jpg", byteArrayOf(1, 2, 3)).copy(digest = sha256(byteArrayOf(1, 2, 3)))
        answer = { byteArrayOf(1, 2, 4) }
        assertEquals(listOf(photo), zip.write(listOf(photo), ByteArrayOutputStream()).failed)
    }

    @Test
    fun `gives up without a connection, and at once without access`() = runBlocking {
        val photos = List(20) { photo("p$it", "$it.jpg") }
        val target = ByteArrayOutputStream()
        answer = { throw IOException("Offline") }
        val offline = zip.write(photos, target)
        assertEquals(photos to Problem.Offline, offline.failed to offline.problem)
        assertEquals("nothing is written without photos", 0, target.size())
        assertTrue(requests.map { it.photoId }.distinct().size <= 4)

        requests.clear()
        answer = { throw GalleryException(Problem.NoAccess) }
        assertEquals(Problem.NoAccess, zip.write(photos, target).problem)
        assertTrue(requests.size <= 2)
    }

    @Test
    fun `completes the ZIP when it is stopped`() = runBlocking {
        val photos = List(20) { photo("p$it", "$it.jpg") }
        val target = folder.newFile()
        var done = 0
        val result = target.outputStream().use { zip.write(photos, it, isStopped = { done >= 5 }, onProgress = { step -> done = step.done }) }
        assertTrue(result.saved in 5..6)
        assertEquals(result.saved, read(target).size)
        assertEquals(20, result.saved + result.failed.size)
        assertNull(result.problem)
    }

    @Test
    fun `reports a full storage`() {
        val full = object : OutputStream() {
            override fun write(b: Int) = throw IOException("No space left on device")
        }
        val photos = List(3) { photo("p$it", "$it.jpg", ByteArray(20_000)) }
        assertThrows(ZipWriteException::class.java) { runBlocking { zip.write(photos, full) } }
    }

    private fun photo(id: String, name: String, bytes: ByteArray = id.toByteArray()): Photo {
        files[id] = bytes
        return Photo(
            id, name, canDelete = false, contentType = "image/jpeg", uploadedAt = "2026-01-01T10:00:00Z", size = bytes.size.toLong(),
        )
    }

    private fun read(file: File): Map<String, ByteArray> = ZipFile(file).use { zip ->
        zip.entries().asSequence().associate { it.name to zip.getInputStream(it).use { bytes -> bytes.readBytes() } }
    }
}
