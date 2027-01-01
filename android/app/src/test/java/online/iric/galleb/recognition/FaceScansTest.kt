package online.iric.galleb.recognition

import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FaceScansTest {
    private val album = TestAlbum(listOf(1, 2), listOf(1))
    private val reading = FakeReading()

    private fun TestScope.scans() = FaceScans(this, reading, StandardTestDispatcher(testScheduler))
    private suspend fun FaceScans.start(source: GallerySource = album.demo) =
        start(source, album.demo.album(album.id), album.demo.photos(album.id))

    private val FaceScans.step get() = state.value?.step

    @Test
    fun `asks before it downloads, and scans every photo once`() = runTest {
        reading.missing = 500
        val scans = scans()
        assertTrue(scans.start())
        assertEquals(ScanStep.Looking, scans.step)
        advanceUntilIdle()
        assertEquals(ScanStep.Asking(photos = 2, download = 500), scans.step)
        assertFalse(scans.isRunning)
        scans.clear()
        assertNull(scans.state.value)
        assertEquals(0, reading.opened)

        scans.start()
        advanceUntilIdle()
        scans.confirm()
        assertTrue(scans.isRunning)
        assertFalse("Only one scan runs at a time", scans.start())
        advanceUntilIdle()
        assertEquals(ScanStep.Finished(ScanResult(photos = 2, faces = 3)), scans.step)
        assertEquals(1 to 1, reading.opened to reading.closed)
        assertEquals(listOf(listOf("-", "-"), listOf("-")), album.names())

        scans.start()
        advanceUntilIdle()
        assertEquals(ScanStep.UpToDate, scans.step)
        assertEquals(1, reading.opened)
    }

    @Test
    fun `pauses, goes on and can be cancelled`() = runTest {
        val scans = scans()
        reading.onRead = scans::pause
        scans.start()
        advanceUntilIdle()
        assertEquals(ScanStep.Scanning(total = 2, ScanResult(photos = 1, faces = 2), isPaused = true), scans.step)
        assertEquals(true, scans.state.value?.isWaiting)
        scans.clear()
        advanceUntilIdle()
        assertNull(scans.state.value)
        assertEquals(1, reading.closed)
        assertEquals("What was stored stays", listOf(album.photos[1]), album.recognition.pending(album.id).photoIds)

        scans.start()
        advanceUntilIdle()
        scans.resume()
        advanceUntilIdle()
        assertEquals(ScanStep.Finished(ScanResult(photos = 1, faces = 1)), scans.step)
    }

    @Test
    fun `waits for the user when the connection is lost`() = runTest {
        var isOffline = true
        val source = object : GallerySource by album.demo {
            override fun photoReader() = PhotoReader { if (isOffline) throw IOException("No network") else album.demo.photoReader().read(it) }
        }
        val scans = scans()
        scans.start(source)
        advanceUntilIdle()
        assertEquals(ScanStep.Interrupted(total = 2, ScanResult(), Problem.Offline), scans.step)
        assertTrue(scans.isRunning)
        isOffline = false
        scans.resume()
        advanceUntilIdle()
        assertEquals(ScanStep.Finished(ScanResult(photos = 2, faces = 3)), scans.step)
    }

    @Test
    fun `says why it cannot scan`() = runTest {
        val scans = scans()
        reading.isPossible = false
        scans.start()
        advanceUntilIdle()
        assertEquals(ScanStep.Failed(ScanProblem.NoRuntime), scans.step)

        reading.isPossible = true
        reading.problem = ScanProblem.DifferentResults
        scans.start()
        advanceUntilIdle()
        assertEquals(ScanStep.Failed(ScanProblem.DifferentResults), scans.step)

        album.recognition.switch(album.id, false)
        scans.start()
        advanceUntilIdle()
        val step = scans.step as ScanStep.Refused
        assertEquals(RECOGNITION_OFF, (step.problem as Problem.Failed).code)
    }

    @Test
    fun `scans an edited photo as it was before the edit`() = runTest {
        album.demo.editPhoto(album.id, album.photos[0], QUARTER, 0)
        val scans = scans()
        scans.start()
        advanceUntilIdle()
        assertEquals(ScanStep.Finished(ScanResult(photos = 2, faces = 3)), scans.step)
        val (edited) = album.recognition.read(album.id).photos
        assertEquals(1, edited.editVersion)
        assertEquals(listOf(LEFT_IN_QUARTER, null), edited.faces.map { it.area })
    }

    private class FakeReading : FaceReading {
        var isPossible = true
        var missing = 0L
        var problem: ScanProblem? = null
        var onRead: () -> Unit = {}
        var opened = 0
        var closed = 0

        override suspend fun isPossible() = isPossible
        override suspend fun missingBytes() = missing
        override suspend fun open(onProgress: (Long) -> Unit): FaceReader {
            problem?.let { throw ScanException(it) }
            onProgress(missing)
            missing = 0
            opened++
            return object : FaceReader {
                override suspend fun read(picture: ByteArray) = facesOf(picture).also { onRead() }
                override fun close() {
                    closed++
                }
            }
        }
    }
}
