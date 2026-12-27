package online.iric.galleb.gallery

import java.nio.ByteBuffer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UploadsTest {
    private val album = Album("a", "Alps", AlbumDetails(Role.Contributor, "", "", null, 0, null))
    private val jpeg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0)
    private fun source(name: String, bytes: ByteArray = jpeg) = UploadSource(name) { UploadFile(name, bytes) }

    private fun heic(major: String, compatible: String): ByteArray =
        ByteBuffer.allocate(20).putInt(20).put("ftyp".toByteArray()).put(major.toByteArray()).putInt(0)
            .put(compatible.toByteArray()).array()

    @Test
    fun `still formats accepted and unsupported or corrupt containers rejected`() {
        UploadFile("jpeg", jpeg).validate()
        UploadFile("png", byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10)).validate()
        UploadFile("webp", "RIFF0000WEBP".toByteArray()).validate()
        UploadFile("still.heic", heic("mif1", "heic")).validate()
        for (bytes in listOf(byteArrayOf(), "not a photo".toByteArray(), heic("heic", "hevc"), heic("mif1", "avif"),
            heic("heic", "mif1").copyOf(19))) {
            assertThrows(GalleryException::class.java) { UploadFile("invalid", bytes).validate() }
        }
        val atLimit = ByteArray(MAX_PHOTO_BYTES).apply { jpeg.copyInto(this) }
        UploadFile("limit", atLimit).validate()
        assertThrows(GalleryException::class.java) { UploadFile("oversized", atLimit.copyOf(MAX_PHOTO_BYTES + 1)).validate() }
    }

    @Test
    fun `selections and manual retries preserve identity and original bytes`() = runTest {
        val sent = mutableListOf<UploadItem>()
        var failures = 3
        val queue = UploadQueue(backgroundScope, send = { item, file, progress ->
            assertArrayEquals(jpeg, file.bytes)
            sent += item
            progress(100)
            if (item.index == 0 && failures-- > 0) throw GalleryException(Problem.Failed(503, "Try again"))
        }, changed = {}, lostAccess = {})
        queue.enqueue(album, listOf(source("one"), source("two")))
        runCurrent()
        advanceTimeBy(2000)
        runCurrent()
        assertEquals(listOf(0, 0, 0, 1), sent.map { it.index })
        assertEquals(UploadStage.Failed, queue.items.value[0].stage)
        assertEquals(UploadStage.Succeeded, queue.items.value[1].stage)
        val failed = queue.items.value.first()
        assertTrue(failed.canRetry)
        queue.retry(failed.id)
        queue.retry(failed.id)
        runCurrent()
        assertEquals(2, queue.items.value.size)
        assertEquals(sent.first().batch, sent.last().batch)
        assertEquals(sent.first().index, sent.last().index)
        assertTrue(queue.items.value.all { it.stage == UploadStage.Succeeded })
    }

    @Test
    fun `invalid images and server rejection are not retried`() = runTest {
        var sent = 0
        val queue = UploadQueue(backgroundScope, send = { _, _, _ ->
            sent++
            throw GalleryException(Problem.Failed(415, "Corrupt HEIC or sequence"))
        }, changed = {}, lostAccess = {})
        queue.enqueue(album, listOf(source("invalid", "wrong".toByteArray()), source("sequence")))
        runCurrent()
        assertEquals(1, sent)
        assertTrue(queue.items.value.all { it.stage == UploadStage.Failed && !it.canRetry })
        queue.items.value.forEach { queue.retry(it.id) }
        runCurrent()
        assertEquals(1, sent)
        assertEquals("Corrupt HEIC or sequence", (queue.items.value[1].problem as Problem.Failed).message)
    }

    @Test
    fun `no membership clears pending photos and Readers cannot enqueue`() = runTest {
        var lost = false
        var sent = 0
        val queue = UploadQueue(backgroundScope, send = { _, _, _ ->
            sent++
            throw GalleryException(Problem.NoAccess)
        }, changed = {}, lostAccess = { lost = true })
        assertThrows(GalleryException::class.java) {
            queue.enqueue(album.copy(details = album.details!!.copy(role = Role.Reader)), listOf(source("one")))
        }
        queue.enqueue(album, listOf(source("one"), source("two")))
        runCurrent()
        assertTrue(lost)
        assertEquals(1, sent)
        assertTrue(queue.items.value.isEmpty())
    }

    @Test
    fun `losing access cancels in-flight upload and forgets pending selections`() = runTest {
        val gate = CompletableDeferred<Unit>()
        var attempts = 0
        var ended = 0
        val queue = UploadQueue(backgroundScope, send = { _, _, _ ->
            attempts++
            try { gate.await() } finally { ended++ }
        }, changed = {}, lostAccess = {})
        queue.enqueue(album, listOf(source("one"), source("two")))
        runCurrent()
        assertEquals(1, attempts)
        queue.clear()
        runCurrent()
        assertEquals(1, ended)
        assertTrue(queue.items.value.isEmpty())
        gate.complete(Unit)
        queue.enqueue(album, listOf(source("after access restored")))
        runCurrent()
        assertEquals(2, attempts)
        assertEquals(UploadStage.Succeeded, queue.items.value.single().stage)
    }
}
