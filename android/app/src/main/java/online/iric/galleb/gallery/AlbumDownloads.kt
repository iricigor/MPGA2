package online.iric.galleb.gallery

import java.io.IOException
import java.io.OutputStream
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** How many requests for the details of photos run at the same time. */
private const val REQUESTS = 4

/** The file that the user chose for a ZIP. */
interface ZipTarget {
    /** The name that the file got, which is not always the one that was asked for. */
    fun name(): String

    /** @throws IOException also when the app may not write there. */
    fun open(): OutputStream

    /** Tells that the file is complete. */
    fun keep()

    fun delete()
}

/**
 * @property isPreparing whether the details of some photos are still on their way.
 * @property isHidden whether the user went on with something else while the download runs.
 * @property outcome null while the download runs.
 */
data class AlbumDownload(
    val source: GallerySource,
    val album: Album,
    val progress: ZipProgress,
    val isPreparing: Boolean = false,
    val isHidden: Boolean = false,
    val outcome: DownloadOutcome? = null,
)

sealed interface DownloadOutcome {
    /** The photos that another ZIP could bring. */
    val left: List<Photo>

    /** There is no file when no photo was [saved][ZipResult.saved]. */
    data class Finished(val fileName: String, val result: ZipResult) : DownloadOutcome {
        override val left get() = result.failed
    }

    data class NotWritten(override val left: List<Photo>) : DownloadOutcome
}

/** Downloads albums as ZIP files, one at a time. A download goes on when the user leaves the screen. */
class AlbumDownloads(
    private val scope: CoroutineScope,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val zip: (AlbumDownload) -> PhotoZip = { PhotoZip(it.album.id, it.source.photoReader()) },
) {
    private class Run {
        @Volatile
        var isStopping = false
        var job: Job? = null
    }

    private val current = MutableStateFlow<AlbumDownload?>(null)

    @Volatile
    private var run: Run? = null

    val state: StateFlow<AlbumDownload?> = current.asStateFlow()
    val isRunning get() = current.value.let { it != null && it.outcome == null }

    /** Whether the user sees the [state] in the app, and so needs no notification of the end. */
    var isWatched = false

    /** @return false when there is nothing to do, or when another download is running. */
    fun start(source: GallerySource, album: Album, photos: List<Photo>, target: ZipTarget): Boolean {
        if (isRunning || photos.isEmpty()) return false
        val run = Run().also { this.run = it }
        val isPreparing = photos.any { it.details != DetailsState.Complete }
        val download = AlbumDownload(source, album, ZipProgress(0, photos.size), isPreparing)
        current.value = download
        run.job = scope.launch {
            val outcome = write(download, photos, target, run)
            change(run) { it.copy(isHidden = false, outcome = outcome) }
        }
        return true
    }

    /** A download that was cancelled may still report something, also when the next one runs already. */
    private fun change(run: Run, change: (AlbumDownload) -> AlbumDownload) =
        current.update { if (it != null && this.run === run) change(it) else it }

    private suspend fun write(download: AlbumDownload, photos: List<Photo>, target: ZipTarget, run: Run): DownloadOutcome {
        var isKept = false
        try {
            return withContext(dispatcher) {
                val result = pack(download, photos, target, run)
                val outcome = DownloadOutcome.Finished(target.name(), result)
                isKept = result.saved > 0
                outcome
            }
        } catch (_: ZipWriteException) {
            return DownloadOutcome.NotWritten(photos)
        } catch (_: IOException) {
            return DownloadOutcome.NotWritten(photos)
        } finally {
            withContext(NonCancellable + dispatcher) { if (isKept) target.keep() else target.delete() }
        }
    }

    private suspend fun pack(download: AlbumDownload, photos: List<Photo>, target: ZipTarget, run: Run): ZipResult {
        val complete = try {
            prepare(download, photos, run)
        } catch (e: GalleryException) {
            return ZipResult(saved = 0, gone = 0, failed = photos, problem = e.problem)
        }
        if (complete == null) return ZipResult(saved = 0, gone = 0, failed = photos)
        val gone = photos.size - complete.size
        if (complete.isEmpty()) return ZipResult(saved = 0, gone = gone, failed = emptyList())
        change(run) { it.copy(progress = ZipProgress(0, complete.size), isPreparing = false) }
        val result = target.open().use { output ->
            zip(download).write(complete, output, run::isStopping) { progress -> change(run) { it.copy(progress = progress) } }
        }
        return result.copy(gone = result.gone + gone)
    }

    /**
     * Completes the photos, because their names, sizes and digests are needed. The download asks for them itself: it also
     * goes on when nobody looks at the album any more.
     *
     * @return the photos that are still in the album, or null when the work has to end early.
     */
    private suspend fun prepare(download: AlbumDownload, photos: List<Photo>, run: Run): List<Photo>? {
        val album = download.album
        val missing = photos.filter { it.details != DetailsState.Complete }.map { it.id }
        val atOnce = Semaphore(REQUESTS)
        val found = coroutineScope {
            missing.chunked(maxOf(1, album.details?.photoList ?: 1)).map { ids ->
                async {
                    atOnce.withPermit { if (run.isStopping) emptyList() else download.source.detailedPhotos(album.id, ids) }
                }
            }.awaitAll()
        }.flatten().associate { it.photo.id to it.photo }
        return if (run.isStopping && missing.isNotEmpty()) null
        else photos.mapNotNull { if (it.details == DetailsState.Complete) it else found[it.id] }
    }

    /** Deletes a file that stays empty. */
    fun discard(target: ZipTarget) {
        scope.launch(dispatcher) { target.delete() }
    }

    /** Completes the ZIP with the photos that it has by now. */
    fun finishEarly() {
        run?.isStopping = true
    }

    /** Lets the user go on with something else. */
    fun hide() = current.update { if (it?.outcome == null) it?.copy(isHidden = true) else it }

    fun show() = current.update { it?.copy(isHidden = false) }

    /** Stops a running download and deletes its file, or forgets how the last one ended. */
    fun clear() {
        run?.job?.cancel()
        run = null
        current.value = null
    }
}
