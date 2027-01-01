package online.iric.galleb.gallery

import java.io.IOException
import java.io.OutputStream
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okio.Buffer

/**
 * @property done counts the photos that are packed or no longer in the album.
 * @property bytes how much of the originals is packed.
 * @property totalBytes null when the size of some photo is not known.
 */
data class ZipProgress(val done: Int, val total: Int, val bytes: Long = 0, val totalBytes: Long? = null)

/**
 * @property gone counts the photos that are no longer in the album.
 * @property failed the photos to try again, in the order of the album.
 * @property problem why photos failed, if it is known.
 */
data class ZipResult(val saved: Int, val gone: Int, val failed: List<Photo>, val problem: Problem? = null)

/** The ZIP could not be written, for example because the storage is full. */
class ZipWriteException(cause: IOException) : Exception(cause)

/**
 * Packs unchanged originals into one ZIP. Only the photos being read are in memory.
 *
 * @param reader is asked for each photo when it is its turn, because the links to photos expire.
 * @param pauses how long to wait before trying the same photo again, in milliseconds.
 */
class PhotoZip(
    private val albumId: String,
    private val reader: PhotoReader,
    private val pauses: List<Long> = listOf(1_000, 4_000, 15_000),
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    /**
     * Completes the ZIP also when photos are missing from it.
     *
     * @param photos with their details, which also tell whether a file arrived complete.
     * @param isStopped is asked before each photo. Those not packed by then count as failed.
     */
    suspend fun write(
        photos: List<Photo>, target: OutputStream, isStopped: () -> Boolean = { false }, onProgress: (ZipProgress) -> Unit = {},
    ): ZipResult = withContext(dispatcher) {
        val names = distinctNames(photos.map(Photo::name))
        // Photos are compressed already. The entries say so instead of trying again.
        val zip = ZipOutputStream(target.buffered()).apply { setMethod(ZipOutputStream.STORED) }
        val lock = Mutex()
        val outcomes = arrayOfNulls<Outcome>(photos.size)
        var progress = ZipProgress(0, photos.size, totalBytes = photos.sumOf(Photo::size).takeIf { photos.all { it.size > 0 } })
        var next = 0
        var failedInRow = 0
        var problem: Problem? = null

        suspend fun packNext(): Boolean {
            val index = lock.withLock {
                // Without a connection, waiting for every single photo to fail would take very long.
                if (next == photos.size || failedInRow >= MAX_FAILED_IN_ROW || isStopped()) return false
                next++
            }
            val answer = read(photos[index], isStopped)
            lock.withLock {
                if (answer is Answer.Failed) {
                    problem = answer.problem
                    failedInRow = if (answer.isHopeless) MAX_FAILED_IN_ROW else failedInRow + 1
                    return true
                }
                failedInRow = 0
                progress = if (answer is Answer.Original) {
                    pack(zip, names[index], photos[index], answer)
                    outcomes[index] = Outcome.Saved
                    progress.copy(done = progress.done + 1, bytes = progress.bytes + answer.size)
                } else {
                    outcomes[index] = Outcome.Gone
                    progress.copy(done = progress.done + 1)
                }
                onProgress(progress)
            }
            return true
        }

        onProgress(progress)
        coroutineScope {
            repeat(WORKERS) {
                launch { while (packNext()) Unit }
            }
        }
        val saved = outcomes.count { it == Outcome.Saved }
        writing {
            if (saved > 0) zip.finish()
            zip.flush()
        }
        ZipResult(
            saved = saved,
            gone = outcomes.count { it == Outcome.Gone },
            failed = photos.filterIndexed { index, _ -> outcomes[index] == null },
            problem = problem,
        )
    }

    private enum class Outcome { Saved, Gone }

    private sealed interface Answer {
        class Original(val bytes: ByteArray, val crc: Long) : Answer {
            val size get() = bytes.size.toLong()
        }

        data object Gone : Answer

        class Failed(val problem: Problem) : Answer {
            val isHopeless get() = problem is Problem.SignedOut || problem == Problem.NoAccess
        }
    }

    private suspend fun read(photo: Photo, isStopped: () -> Boolean): Answer {
        var attempt = 0
        while (true) {
            val problem = try {
                val source = reader.read(PhotoImage(albumId, photo.id, PhotoVariant.Original))
                return checked(photo, source.use { it.readByteArray() })
            } catch (e: CancellationException) {
                throw e
            } catch (e: GalleryException) {
                e.problem
            } catch (_: IOException) {
                Problem.Offline
            }
            if ((problem as? Problem.Failed)?.status == 404) return Answer.Gone
            if (attempt == pauses.size || !problem.isTemporary || isStopped()) return Answer.Failed(problem)
            delay(pauses[attempt++])
        }
    }

    /** Makes sure that this is the file that was added, because a broken connection may cut it short. */
    private fun checked(photo: Photo, bytes: ByteArray): Answer.Original {
        val isComplete = (photo.size == 0L || photo.size == bytes.size.toLong()) &&
            (!DIGEST.matches(photo.digest) || photo.digest == sha256(bytes))
        if (!isComplete) throw IOException("The photo arrived incomplete.")
        return Answer.Original(bytes, CRC32().apply { update(bytes) }.value)
    }

    private fun pack(zip: ZipOutputStream, name: String, photo: Photo, original: Answer.Original) = writing {
        val entry = ZipEntry(name)
        entry.time = fileTime(photo).toEpochMilli()
        entry.size = original.size
        entry.compressedSize = original.size
        entry.crc = original.crc
        zip.putNextEntry(entry)
        zip.write(original.bytes)
        zip.closeEntry()
    }

    private inline fun writing(action: () -> Unit) = try {
        action()
    } catch (e: IOException) {
        throw ZipWriteException(e)
    }

    private companion object {
        /** Each holds one original in memory. */
        const val WORKERS = 2
        const val MAX_FAILED_IN_ROW = 3
        val DIGEST = Regex("[0-9a-f]{64}")
    }
}
