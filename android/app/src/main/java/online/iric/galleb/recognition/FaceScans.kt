package online.iric.galleb.recognition

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem

/** How far a scan is. */
sealed interface ScanStep {
    /** Asks the gallery which photos are new. */
    data object Looking : ScanStep

    /** Waits for the user to agree to the download. Nothing runs meanwhile. */
    data class Asking(val photos: Int, val download: Long) : ScanStep

    /** @property download the size of what is missing on this device, or 0. */
    data class Preparing(val received: Long = 0, val download: Long = 0) : ScanStep

    data class Scanning(val total: Int, val result: ScanResult = ScanResult(), val isPaused: Boolean = false) : ScanStep

    /** The connection was lost, and the user decides when to go on. */
    data class Interrupted(val total: Int, val result: ScanResult, val problem: Problem) : ScanStep

    sealed interface End : ScanStep

    /** There was no new photo. */
    data object UpToDate : End

    data class Finished(val result: ScanResult) : End

    /** The gallery does not accept the results, for example because recognition was turned off meanwhile. */
    data class Refused(val problem: Problem) : End

    data class Failed(val problem: ScanProblem) : End
}

data class FaceScan(val source: GallerySource, val album: Album, val step: ScanStep) {
    val isRunning get() = step !is ScanStep.Asking && step !is ScanStep.End

    /** Whether nothing happens until the user continues. */
    val isWaiting get() = step is ScanStep.Interrupted || (step as? ScanStep.Scanning)?.isPaused == true
}

/** Finds the faces in the photos of an album, one album at a time. A scan goes on when the user leaves the screen. */
class FaceScans(
    private val scope: CoroutineScope,
    private val faces: FaceReading,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private class Run(val source: GallerySource, val album: Album) {
        var photos = emptyList<Photo>()
        val isHeld = MutableStateFlow(false)
        var job: Job? = null
    }

    private val current = MutableStateFlow<FaceScan?>(null)

    @Volatile
    private var run: Run? = null

    val state: StateFlow<FaceScan?> = current.asStateFlow()
    val isRunning get() = current.value?.isRunning == true

    /** Whether the user sees the [state] in the app, and so needs no notification of the end. */
    var isWatched = false

    /**
     * Scans the photos that nobody has scanned yet and this user may scan. Asks first when something has to be downloaded.
     *
     * @param photos the album's photos in their order.
     * @return false when another scan is running.
     */
    fun start(source: GallerySource, album: Album, photos: List<Photo>): Boolean {
        if (isRunning) return false
        clear()
        val run = Run(source, album).also { this.run = it }
        current.value = FaceScan(source, album, ScanStep.Looking)
        launch(run) {
            if (!faces.isPossible()) throw ScanException(ScanProblem.NoRuntime)
            val pending = source.recognition.pending(album.id).photoIds.toSet()
            run.photos = photos.filter { it.id in pending }
            val download = faces.missingBytes()
            when {
                run.photos.isEmpty() -> change(run) { ScanStep.UpToDate }
                download > 0 -> change(run) { ScanStep.Asking(run.photos.size, download) }
                else -> scan(run)
            }
        }
        return true
    }

    /** Agrees to the download. */
    fun confirm() {
        val run = run ?: return
        if (current.value?.step !is ScanStep.Asking) return
        change(run) { ScanStep.Preparing() }
        launch(run) { scan(run) }
    }

    /** Takes effect after the photo that is being examined. */
    fun pause() {
        val run = run ?: return
        run.isHeld.value = true
        change(run) { if (it is ScanStep.Scanning) it.copy(isPaused = true) else it }
    }

    /** Goes on after a pause or a problem with the connection. */
    fun resume() {
        val run = run ?: return
        change(run) {
            when (it) {
                is ScanStep.Scanning -> it.copy(isPaused = false)
                is ScanStep.Interrupted -> ScanStep.Scanning(it.total, it.result)
                else -> it
            }
        }
        run.isHeld.value = false
    }

    /** Ends the scan, or forgets how it ended. What was stored stays. */
    fun clear() {
        run?.job?.cancel()
        run = null
        current.value = null
    }

    private fun launch(run: Run, work: suspend () -> Unit) {
        run.job = scope.launch {
            try {
                work()
            } catch (e: GalleryException) {
                change(run) { ScanStep.Refused(e.problem) }
            } catch (e: ScanException) {
                change(run) { ScanStep.Failed(e.problem) }
            }
        }
    }

    private suspend fun scan(run: Run) {
        val download = faces.missingBytes()
        change(run) { ScanStep.Preparing(download = download) }
        faces.open { received -> change(run) { ScanStep.Preparing(received, download) } }.use { reader ->
            change(run) { ScanStep.Scanning(run.photos.size, isPaused = run.isHeld.value) }
            val result = scanPhotos(run.photos.map(Photo::id), Steps(run, reader))
            change(run) { ScanStep.Finished(result) }
        }
    }

    /** A scan that was cancelled may still report something, also when the next one runs already. */
    private fun change(run: Run, change: (ScanStep) -> ScanStep) =
        current.update { if (it != null && this.run === run) it.copy(step = change(it.step)) else it }

    private inner class Steps(private val run: Run, private val reader: FaceReader) : ScanSteps {
        private val photos = run.photos.associateBy(Photo::id)

        /**
         * A preview without edits, which is the same file for every device. The stored areas refer to it, so a scan stays
         * right when the photo is edited or reverted. This is the only place that chooses the picture.
         */
        override suspend fun picture(photoId: String): ByteArray {
            val image = photos.getValue(photoId).image(run.album.id, PhotoVariant.Unedited)
            return withContext(dispatcher) { run.source.photoReader().read(image).use { it.readByteArray() } }
        }

        override suspend fun read(picture: ByteArray) = reader.read(picture)

        override suspend fun save(photoId: String, faces: List<ScannedFace>) =
            run.source.recognition.save(run.album.id, photoId, faces)

        override suspend fun turn() {
            run.isHeld.first { !it }
        }

        override suspend fun interrupted(problem: Problem) {
            run.isHeld.value = true
            change(run) { if (it is ScanStep.Scanning) ScanStep.Interrupted(it.total, it.result, problem) else it }
            turn()
        }

        override fun onProgress(result: ScanResult) =
            change(run) { if (it is ScanStep.Scanning) it.copy(result = result) else it }
    }
}
