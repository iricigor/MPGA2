package online.iric.galleb.recognition

import java.io.IOException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoRefused
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ScanPhotosTest {
    private open class Steps : ScanSteps {
        val loaded = mutableListOf<String>()
        val saved = mutableListOf<String>()
        val progress = mutableListOf<Int>()
        var interruptions = 0

        override suspend fun picture(photoId: String): ByteArray {
            loaded += photoId
            return photoId.toByteArray()
        }

        override suspend fun read(picture: ByteArray): List<ScannedFace>? = facesOf(byteArrayOf(1))
        override suspend fun save(photoId: String, faces: List<ScannedFace>) {
            saved += photoId
        }

        override suspend fun turn() = Unit
        override suspend fun interrupted(problem: Problem) {
            interruptions++
        }

        override fun onProgress(result: ScanResult) {
            progress += result.photos
        }
    }

    private fun failure(status: Int, code: String? = null) = GalleryException(Problem.Failed(status, "No", code))

    @Test
    fun `counts photos that have a problem and goes on`() = runTest {
        val steps = object : Steps() {
            override suspend fun picture(photoId: String): ByteArray {
                val picture = super.picture(photoId)
                if (photoId == "flaky" && loaded.count { it == photoId } == 1) throw IOException("Reset")
                if (photoId == "lost") throw PhotoRefused()
                return picture
            }

            override suspend fun read(picture: ByteArray) = if (String(picture) == "damaged") null else super.read(picture)

            override suspend fun save(photoId: String, faces: List<ScannedFace>) {
                if (photoId == "deleted") throw failure(404)
                super.save(photoId, faces)
            }
        }
        val result = scanPhotos(listOf("a", "flaky", "damaged", "deleted", "lost", "b"), steps)
        assertEquals(ScanResult(photos = 6, faces = 3, unreadable = 1, failed = 1, gone = 1), result)
        assertEquals(listOf("a", "flaky", "b"), steps.saved)
        assertEquals((1..6).toList(), steps.progress)
        assertEquals(0, steps.interruptions)
        assertEquals(listOf("a", "flaky", "flaky", "damaged", "deleted", "lost", "lost", "b"), steps.loaded)
    }

    @Test
    fun `asks the user once when the connection is lost, and leaves the photo for later`() = runTest {
        val steps = object : Steps() {
            override suspend fun save(photoId: String, faces: List<ScannedFace>) {
                if (photoId == "a") throw failure(503)
                super.save(photoId, faces)
            }
        }
        assertEquals(ScanResult(photos = 2, faces = 1, failed = 1), scanPhotos(listOf("a", "b"), steps, retryAfter = 5.seconds))
        assertEquals(1, steps.interruptions)
        assertEquals(5_000, currentTime)
    }

    @Test
    fun `ends when the gallery does not accept results any more`() = runTest {
        val steps = object : Steps() {
            override suspend fun save(photoId: String, faces: List<ScannedFace>) {
                if (photoId == "b") throw failure(409, RECOGNITION_OFF)
                super.save(photoId, faces)
            }
        }
        val problem = runCatching { scanPhotos(listOf("a", "b", "c"), steps) }.exceptionOrNull() as? GalleryException
        assertEquals(RECOGNITION_OFF, (problem?.problem as? Problem.Failed)?.code)
        assertEquals(listOf("a"), steps.saved)
        assertEquals(listOf(1), steps.progress)
    }
}
