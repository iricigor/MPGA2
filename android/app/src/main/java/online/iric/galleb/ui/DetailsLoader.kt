package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo

/** How many requests for one purpose run at the same time. */
private const val AT_ONCE = 4

/**
 * Completes the photos of an album that was opened with the short list of them. Use it on the main thread only.
 *
 * @param page what is known about the album.
 * @param change changes that, without loading the album again.
 * @param request asks for the details of at most as many photos as the album allows, and leaves out those that are gone.
 */
class DetailsLoader(
    private val scope: CoroutineScope,
    private val page: () -> AlbumPage?,
    private val change: ((AlbumPage) -> AlbumPage) -> Unit,
    private val request: suspend (photoIds: List<String>) -> List<Photo>,
) {
    /** @property photos the complete ones, without those that have to be asked for again. */
    private class Answer(val photos: List<Photo> = emptyList(), val failure: GalleryException? = null)

    /** What is on its way, by photo. An album that is loaded again starts anew: older answers don't count. */
    private var running = mutableMapOf<String, Deferred<Answer>>()

    /** The user's changes so far. An answer that was asked for before the last one must not undo it. */
    private val changes = mutableMapOf<String, Int>()

    /**
     * Takes over the list of an album that was loaded, maybe not for the first time. What was [known] about its photos is
     * shown until the latest details arrive. Show the result right away, so that nothing can arrive in between.
     */
    fun renew(listed: List<Photo>, known: List<Photo>): List<Photo> {
        running = mutableMapOf()
        val old = known.associateBy { it.id }
        return listed.map { photo -> old[photo.id]?.let(photo::withDetailsOf) ?: photo }
    }

    /** Tells that the user changed a photo. */
    fun changed(photoId: String) {
        changes[photoId] = (changes[photoId] ?: 0) + 1
    }

    /**
     * Completes these photos, or all of the album, and returns them without those that are gone. They are all complete even
     * if the album is loaded again meanwhile. Nobody waits for a photo twice, because requests on their way are shared.
     * Fails with a [GalleryException] when one of them fails.
     */
    suspend fun load(photoIds: List<String>? = null): List<Photo> {
        val wanted = photoIds ?: page()?.photos.orEmpty().map { it.id }
        val found = mutableMapOf<String, Photo>()
        fun missing(): List<String> {
            val incomplete = mutableSetOf<String>()
            page()?.photos.orEmpty().forEach { if (it.details == DetailsState.Complete) found[it.id] = it else incomplete += it.id }
            return wanted.filter { it in incomplete && it !in found }
        }
        coroutineScope {
            List(AT_ONCE) {
                async {
                    var missing = missing()
                    while (missing.isNotEmpty()) {
                        val free = missing.filter { it !in running }
                        val answer = (if (free.isEmpty()) running.getValue(missing.first()) else start(free.take(atMost()))).await()
                        answer.failure?.let { throw it }
                        answer.photos.associateByTo(found) { it.id }
                        missing = missing()
                    }
                }
            }.awaitAll()
        }
        val left = page()?.photos.orEmpty().mapTo(mutableSetOf()) { it.id }
        return wanted.mapNotNull { id -> found[id]?.takeIf { id in left } }
    }

    private fun atMost() = page()?.album?.details?.photoList?.coerceAtLeast(1) ?: 1

    /** The request goes on when nobody waits for it any more, and it can't fail anybody who doesn't. */
    private fun start(photoIds: List<String>): Deferred<Answer> {
        val requests = running
        val before = photoIds.map { changes[it] }
        val arrival = scope.async(start = CoroutineStart.LAZY) {
            try {
                val complete = request(photoIds).associateBy { it.id }
                if (running !== requests) return@async Answer()
                val unchanged = photoIds.filterIndexedTo(mutableSetOf()) { index, id -> changes[id] == before[index] }
                change { it.completed(unchanged, complete) }
                Answer(complete.values.filter { it.id in unchanged })
            } catch (e: GalleryException) {
                Answer(failure = e)
            } finally {
                requests -= photoIds.toSet()
            }
        }
        photoIds.forEach { requests[it] = arrival }
        arrival.start()
        return arrival
    }
}

/** @param asked the photos that were asked for. Those that are not among the [complete] ones are gone. */
private fun AlbumPage.completed(asked: Set<String>, complete: Map<String, Photo>): AlbumPage {
    val before = photos ?: return this
    val left = before.mapNotNull { photo ->
        if (photo.id !in asked) photo
        else complete[photo.id]?.let { if (photo.details == DetailsState.Complete) photo else it }
    }
    val gone = before.size - left.size
    return if (gone == 0) copy(photos = left)
    else AlbumPage(album.copy(details = album.details?.run { copy(photoCount = maxOf(0, photoCount - gone)) }), left)
}

/** Details from before still fit a photo of the short list while it has the same picture. */
private fun Photo.withDetailsOf(old: Photo): Photo =
    if (details == DetailsState.Complete || !old.hasDetails || (old.editVersion ?: 0) != (editVersion ?: 0)) this
    else old.copy(
        date = date,
        captured = captured,
        fileDate = fileDate,
        uploadedAt = uploadedAt,
        width = width,
        height = height,
        shownWidth = shownWidth,
        shownHeight = shownHeight,
        editVersion = editVersion,
        location = location,
        listedTags = listedTags,
        description = old.description?.copy(tags = listedTags),
        details = DetailsState.Outdated,
    )
