package online.iric.galleb.ui

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant

/** Each request is filled up to this many photos. */
private const val BATCH = 50
private const val AT_ONCE = 2

/** How many seconds pass after a failure, and after each further one. */
private val PAUSES = listOf(2, 5, 15, 60)

/**
 * Loads the details of the photos that are near the screen, and of those around them. Use it on the main thread only.
 *
 * @param photo what is known about a photo of the page.
 * @param load completes photos.
 */
class NearbyDetails(
    private val scope: CoroutineScope,
    private val photo: (photoId: String) -> Photo?,
    private val load: suspend (photoIds: List<String>) -> Unit,
) {
    private var near = emptyList<String>()
    private var order = emptyList<String>()

    /** The photos of thumbnails that wait, once for each of them. */
    private val waiting = mutableListOf<String>()

    /** What is on its way. */
    private val asked = mutableSetOf<String>()

    /** Photos that stayed incomplete even so, and would be asked for again and again. */
    private var stuck = mutableSetOf<String>()
    private var running = 0
    private var failures = 0
    private var pause: Job? = null
    private var isPlanned = false
    private var isClosed = false

    /** Changes whenever a thumbnail may have waited long enough. */
    private val news = MutableStateFlow(0)

    /**
     * Replaces what is near.
     *
     * @param photoIds the most important photo comes first.
     * @param order all photos of the page as they follow each other.
     */
    fun near(photoIds: List<String>, order: List<String>) {
        near = photoIds
        this.order = order
        plan()
    }

    /** Waits for the details of a photo that are on their way, because they bring the link to its thumbnail. */
    suspend fun await(thumbnail: PhotoImage) {
        if (!canWait(thumbnail)) return
        waiting += thumbnail.photoId
        plan()
        try {
            news.first { !canWait(thumbnail) }
        } finally {
            waiting -= thumbnail.photoId
        }
    }

    /** Tells that the album was loaded again. */
    fun renew() {
        stuck = mutableSetOf()
        plan()
    }

    fun close() {
        isClosed = true
        pause?.cancel()
        news.value++
    }

    /** Collects what the screen asks for at the same time. */
    private fun plan() {
        if (isPlanned || isClosed) return
        isPlanned = true
        scope.launch {
            yield()
            isPlanned = false
            start()
            news.value++
        }
    }

    private fun start() {
        while (!isClosed && pause == null && running < AT_ONCE) {
            val batch = nextBatch().ifEmpty { return }
            val stuck = stuck
            asked += batch
            running++
            scope.launch {
                try {
                    load(batch)
                    failures = 0
                    stuck += batch.filter(::isIncomplete)
                } catch (_: GalleryException) {
                    rest()
                }
                asked -= batch.toSet()
                running--
                news.value++
                start()
            }
        }
    }

    /** What is near by then is asked for afterwards. Two requests that fail together count as one failure. */
    private fun rest() {
        if (pause != null) return
        val time = PAUSES[minOf(failures++, PAUSES.lastIndex)].seconds
        pause = scope.launch {
            delay(time)
            pause = null
            start()
        }
    }

    private fun nextBatch(): List<String> {
        val batch = linkedSetOf<String>()
        fun add(photoId: String?) {
            if (photoId != null && batch.size < BATCH && photoId !in asked && photoId !in stuck && isIncomplete(photoId)) batch += photoId
        }
        near.forEach(::add)
        waiting.forEach(::add)
        if (batch.isEmpty()) return emptyList()
        val middle = order.indexOf(batch.first())
        var away = 1
        while (batch.size < BATCH && away < order.size) {
            add(order.getOrNull(middle + away))
            add(order.getOrNull(middle - away))
            away++
        }
        return batch.toList()
    }

    private fun isIncomplete(photoId: String) = photo(photoId)?.let { it.details != DetailsState.Complete } == true

    /** Without a connection, the picture had better say soon that it can't be shown. A cover can have a picture of its own. */
    private fun canWait(thumbnail: PhotoImage) =
        !isClosed && pause == null && thumbnail.photoId !in stuck && isIncomplete(thumbnail.photoId) &&
            photo(thumbnail.photoId)?.image(thumbnail.albumId, PhotoVariant.Thumbnail) == thumbnail
}
