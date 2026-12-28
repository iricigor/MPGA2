package online.iric.galleb.recognition

import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.supervisorScope
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoRefused
import online.iric.galleb.gallery.Problem

/**
 * @property photos how many photos are done, with or without a result.
 * @property unreadable damaged pictures, and those in a format that this device cannot read.
 * @property failed photos to try again in a later scan.
 * @property gone photos that somebody deleted meanwhile.
 */
data class ScanResult(
    val photos: Int = 0, val faces: Int = 0, val unreadable: Int = 0, val failed: Int = 0, val gone: Int = 0,
)

interface ScanSteps {
    suspend fun picture(photoId: String): ByteArray

    /** Returns the faces in a picture, or null when the picture cannot be read. */
    suspend fun read(picture: ByteArray): List<ScannedFace>?

    suspend fun save(photoId: String, faces: List<ScannedFace>)

    /** Returns once the next photo may begin. */
    suspend fun turn()

    /** Returns when the user wants to go on after a problem with the connection. */
    suspend fun interrupted(problem: Problem)

    fun onProgress(result: ScanResult)
}

/** What to do with a photo that has no result. */
private class Skipped(val isGone: Boolean) : Exception()

/**
 * Scans one photo after another, by the same rules as src/recognition/scan.ts. Problems of a single photo are counted and
 * the scan goes on. Everything else, such as recognition being turned off meanwhile, ends it with a [GalleryException].
 */
suspend fun scanPhotos(photoIds: List<String>, steps: ScanSteps, retryAfter: Duration = 2.seconds): ScanResult = supervisorScope {
    /** Repeats a step that needs the network: once quietly, and once more when the user says so. */
    suspend fun <T> steady(step: suspend (attempt: Int) -> T): T {
        var attempt = 0
        while (true) {
            // Null when the picture itself is not available, although the service answers.
            val problem = try {
                return step(attempt)
            } catch (e: CancellationException) {
                throw e
            } catch (e: GalleryException) {
                e.problem
            } catch (_: PhotoRefused) {
                null
            } catch (_: IOException) {
                Problem.Offline
            }
            if ((problem as? Problem.Failed)?.status == 404) throw Skipped(isGone = true)
            if (problem?.isTemporary == false) throw GalleryException(problem)
            if (attempt > 0 && (problem == null || attempt > 1)) throw Skipped(isGone = false)
            if (attempt == 0 || problem == null) delay(retryAfter) else steps.interrupted(problem)
            attempt++
        }
    }

    var result = ScanResult()
    var next: Deferred<ByteArray>? = null
    for ((index, photoId) in photoIds.withIndex()) {
        steps.turn()
        val early = next
        next = null
        try {
            val picture = steady { attempt -> if (attempt == 0 && early != null) early.await() else steps.picture(photoId) }
            // The next picture arrives while this one is examined.
            next = photoIds.getOrNull(index + 1)?.let { async { steps.picture(it) } }
            val faces = steps.read(picture)
            if (faces == null) {
                result = result.copy(unreadable = result.unreadable + 1)
            } else {
                steady { steps.save(photoId, faces) }
                result = result.copy(faces = result.faces + faces.size)
            }
        } catch (e: Skipped) {
            result = if (e.isGone) result.copy(gone = result.gone + 1) else result.copy(failed = result.failed + 1)
        }
        result = result.copy(photos = result.photos + 1)
        steps.onProgress(result)
    }
    result
}
