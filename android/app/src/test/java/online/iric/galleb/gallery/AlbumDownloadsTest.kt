package online.iric.galleb.gallery

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.zip.ZipInputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AlbumDownloadsTest {
    private val source = sampleGallery("Demo Admin", "demo.admin@example.com")
    private val album = Album("album", "Album", null)
    private val photos = List(5) { Photo("p$it", "$it.jpg", canDelete = false, contentType = "image/jpeg", uploadedAt = "", size = 2) }
    private var answer: suspend (PhotoImage) -> ByteArray = { it.photoId.toByteArray() }
    private val downloads = AlbumDownloads(CoroutineScope(Dispatchers.Unconfined), Dispatchers.Unconfined) { download ->
        PhotoZip(download.album.id, PhotoReader { Buffer().write(answer(it)) }, pauses = emptyList(), Dispatchers.Unconfined)
    }
    private val state get() = downloads.state.value

    @Test
    fun `keeps the file and tells its name`() {
        val file = Target()
        assertTrue(downloads.start(source, album, photos, file))
        assertEquals(DownloadOutcome.Finished("Album (1).zip", ZipResult(saved = 5, gone = 0, failed = emptyList())), state?.outcome)
        assertEquals(ZipProgress(5, 5, 10, 10), state?.progress)
        assertEquals(photos.map(Photo::name).toSet(), file.names())
        assertTrue(file.isClosed && file.isKept)
        assertFalse(file.isDeleted || downloads.isRunning)

        downloads.clear()
        assertNull(state)
        assertFalse("Forgetting a download must not delete its file", file.isDeleted)
    }

    @Test
    fun `does one download at a time, which the user can hide until it ends`() {
        val gate = CompletableDeferred<Unit>()
        answer = { gate.await(); it.photoId.toByteArray() }
        val second = Target()
        assertFalse("There is nothing to download", downloads.start(source, album, emptyList(), second))
        assertTrue(downloads.start(source, album, photos, Target()))
        assertFalse(downloads.start(source, album, photos, second))
        assertFalse(second.isOpened)

        downloads.hide()
        assertEquals(true, state?.isHidden)
        gate.complete(Unit)
        assertEquals("The end is always shown", false, state?.isHidden)
        downloads.hide()
        assertEquals(false, state?.isHidden)
        assertTrue(downloads.start(source, album, photos, second))
    }

    @Test
    fun `deletes the file of a download that is cancelled`() {
        val gate = CompletableDeferred<Unit>()
        answer = { if (it.photoId == "p0") "p0".toByteArray() else { gate.await(); it.photoId.toByteArray() } }
        val file = Target()
        downloads.start(source, album, photos, file)
        assertEquals(1, state?.progress?.done)
        downloads.clear()
        assertNull(state)
        assertTrue(file.isClosed && file.isDeleted)

        val next = Target()
        downloads.start(source, album, photos, next)
        gate.complete(Unit)
        assertEquals(5, (state?.outcome as DownloadOutcome.Finished).result.saved)
        assertFalse(next.isDeleted)
    }

    @Test
    fun `leaves no file behind without photos in it`() {
        val full = Target(failure = IOException("No space left on device"))
        downloads.start(source, album, photos, full)
        assertEquals(DownloadOutcome.NotWritten(photos), state?.outcome)
        assertTrue(full.isDeleted)

        answer = { throw IOException("Offline") }
        val empty = Target()
        downloads.start(source, album, photos, empty)
        assertEquals(photos, state?.outcome?.left)
        assertTrue(empty.isDeleted)
    }

    @Test
    fun `completes the file early when Android ends the work`() {
        answer = { downloads.finishEarly(); it.photoId.toByteArray() }
        val file = Target()
        downloads.start(source, album, photos, file)
        assertEquals(photos.drop(1), state?.outcome?.left)
        assertEquals(setOf("0.jpg"), file.names())
        assertFalse(file.isDeleted)
    }

    @Test
    fun `loads missing details before it writes anything`() {
        val service = ShortList(List(51) { photos[0].copy(id = "p$it", name = "$it.jpg", size = "p$it".length.toLong()) })
        val gate = CompletableDeferred<Unit>()
        service.wait = { gate.await() }
        val file = Target()
        downloads.start(service, service.album, service.listed, file)
        assertEquals(true, state?.isPreparing)
        assertFalse(file.isOpened)

        gate.complete(Unit)
        assertEquals(listOf(50, 1), service.asked.map { it.size })
        assertEquals(false, state?.isPreparing)
        assertEquals(51, (state?.outcome as DownloadOutcome.Finished).result.saved)
        assertEquals("The names come with the details", service.photos.map { it.name }.toSet(), file.names())
        assertEquals("So do the sizes", 51, state?.progress?.done)
    }

    @Test
    fun `counts photos that are gone before the download begins`() {
        val service = ShortList(photos)
        service.photos -= photos[1]
        answer = { if (it.photoId == "p2") throw GalleryException(Problem.Failed(404, null)) else it.photoId.toByteArray() }
        downloads.start(service, service.album, service.listed, Target())
        assertEquals(ZipResult(saved = 3, gone = 2, failed = emptyList()), (state?.outcome as DownloadOutcome.Finished).result)

        service.photos = emptyList()
        val file = Target()
        downloads.start(service, service.album, service.listed, file)
        assertEquals(ZipResult(saved = 0, gone = 5, failed = emptyList()), (state?.outcome as DownloadOutcome.Finished).result)
        assertTrue("An empty file helps nobody", file.isDeleted && !file.isOpened)
    }

    @Test
    fun `tries again after the details could not be loaded`() {
        val service = ShortList(photos)
        service.wait = { throw GalleryException(Problem.Offline) }
        val file = Target()
        downloads.start(service, service.album, service.listed, file)
        val result = (state?.outcome as DownloadOutcome.Finished).result
        assertEquals(ZipResult(saved = 0, gone = 0, failed = service.listed, problem = Problem.Offline), result)
        assertTrue(file.isDeleted && !file.isOpened)

        service.wait = {}
        downloads.start(service, service.album, result.failed, Target())
        assertEquals(5, (state?.outcome as DownloadOutcome.Finished).result.saved)
    }

    @Test
    fun `can be cancelled or ended before the details are there`() {
        val service = ShortList(photos)
        val gate = CompletableDeferred<Unit>()
        service.wait = { gate.await() }
        val cancelled = Target()
        downloads.start(service, service.album, service.listed, cancelled)
        downloads.clear()
        assertNull(state)
        assertTrue(cancelled.isDeleted && !cancelled.isOpened)

        val ended = Target()
        downloads.start(service, service.album, service.listed, ended)
        downloads.finishEarly()
        gate.complete(Unit)
        assertEquals("None of them is gone", service.listed, state?.outcome?.left)
        assertTrue(ended.isDeleted && !ended.isOpened)
    }

    /** A service that gives the details of the [photos] only when it is asked for them. */
    private inner class ShortList(var photos: List<Photo>) : GallerySource by source {
        val album = Album(
            "album", "Album", checkNotNull(runBlocking { source.albumListing() }.items.first().details).copy(photoList = 50),
        )
        val listed = photos.map { it.copy(name = "", size = 0, details = DetailsState.Missing) }
        val asked = mutableListOf<List<String>>()
        var wait: suspend () -> Unit = {}

        override suspend fun detailedPhotos(albumId: String, photoIds: List<String>): List<DetailedPhoto> {
            asked += photoIds
            wait()
            return photos.filter { it.id in photoIds }.map { DetailedPhoto(it, null) }
        }
    }

    private class Target(private val failure: IOException? = null) : ZipTarget {
        private val bytes = ByteArrayOutputStream()
        var isOpened = false
        var isClosed = false
        var isDeleted = false
        var isKept = false

        override fun name() = "Album (1).zip"

        override fun open(): OutputStream {
            isOpened = true
            return object : OutputStream() {
                override fun write(b: Int) = failure?.let { throw it } ?: bytes.write(b)
                override fun close() {
                    isClosed = true
                }
            }
        }

        override fun keep() {
            isKept = true
        }

        override fun delete() {
            isDeleted = true
        }

        fun names(): Set<String> = ZipInputStream(ByteArrayInputStream(bytes.toByteArray())).use { zip ->
            generateSequence { zip.nextEntry }.map { it.name }.toSet()
        }
    }
}
