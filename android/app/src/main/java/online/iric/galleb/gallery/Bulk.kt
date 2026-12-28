package online.iric.galleb.gallery

import kotlinx.coroutines.delay

/** Why an action left a photo out. Trying again would not change that. */
enum class SkipReason { Forbidden, Gone, Duplicate, TooManyTags }

sealed interface PhotoOutcome {
    data object Done : PhotoOutcome

    data class Skipped(val reason: SkipReason) : PhotoOutcome

    /** The photo is as it was before, and the action can be repeated. */
    data object Failed : PhotoOutcome
}

/**
 * What an action did with several photos.
 *
 * @property left the photos to try again, in the order in which they were chosen.
 * @property problem why photos are left, if the gallery service told.
 */
data class BulkResult(
    val done: Int = 0,
    val skipped: Map<SkipReason, Int> = emptyMap(),
    val left: List<String> = emptyList(),
    val isStopped: Boolean = false,
    val problem: Problem? = null,
) {
    /** The result of this attempt together with an [earlier] one. */
    fun after(earlier: BulkResult) = copy(
        done = done + earlier.done,
        skipped = (skipped.keys + earlier.skipped.keys).associateWith { (skipped[it] ?: 0) + (earlier.skipped[it] ?: 0) },
    )
}

/** What to do with a few of the photos, see [runBulk]. */
typealias BulkWork = suspend (List<String>) -> Map<String, PhotoOutcome>

/** Tells that the action as a whole is refused, so that every further photo would fail as well. */
class HopelessException(val problem: Problem) : Exception(problem.toString())

/** Gives up when this many requests in a row change nothing, as they do without a connection. */
private const val MAX_FAILED_IN_ROW = 3

/**
 * Does the same to many photos, a few at a time.
 *
 * @param isStopped is asked between the requests, so that every photo is either changed or as it was.
 * @param onProgress receives how many photos are settled.
 */
suspend fun runBulk(
    ids: List<String>,
    size: Int = 1,
    isStopped: () -> Boolean = { false },
    onProgress: (Int) -> Unit = {},
    work: BulkWork,
): BulkResult {
    val outcomes = mutableMapOf<String, PhotoOutcome>()
    var problem: Problem? = null
    var isHopeless = false
    var failedInRow = 0
    for (some in ids.chunked(size)) {
        if (isStopped()) break
        try {
            outcomes += work(some)
        } catch (e: HopelessException) {
            problem = e.problem
            isHopeless = true
        } catch (e: GalleryException) {
            problem = e.problem
            isHopeless = e.problem is Problem.SignedOut || e.problem == Problem.NoAccess
        }
        onProgress(outcomes.size)
        failedInRow = if (some.any { !outcomes[it].isLeft }) 0 else failedInRow + 1
        if (isHopeless || failedInRow == MAX_FAILED_IN_ROW) break
    }
    return BulkResult(
        done = outcomes.values.count { it == PhotoOutcome.Done },
        skipped = outcomes.values.filterIsInstance<PhotoOutcome.Skipped>().groupingBy { it.reason }.eachCount(),
        left = ids.filter { outcomes[it].isLeft },
        isStopped = isStopped(),
        problem = problem,
    )
}

private val PhotoOutcome?.isLeft get() = this == null || this == PhotoOutcome.Failed

/** Changes one photo. That it is gone or that the user may not change it says nothing about the other photos. */
private suspend fun settle(change: suspend () -> PhotoOutcome): PhotoOutcome = try {
    change()
} catch (e: GalleryException) {
    when ((e.problem as? Problem.Failed)?.status) {
        404 -> PhotoOutcome.Skipped(SkipReason.Gone)
        403 -> PhotoOutcome.Skipped(SkipReason.Forbidden)
        else -> throw e
    }
}

/** @param onCleanup is called when files of a deleted photo are still stored. */
fun GallerySource.deleting(albumId: String, onCleanup: () -> Unit = {}): BulkWork = { ids ->
    ids.associateWith { id ->
        settle {
            if (deletePhoto(albumId, id).cleanupPending) onCleanup()
            PhotoOutcome.Done
        }
    }
}

fun GallerySource.moving(albumId: String, targetId: String): BulkWork = { ids ->
    try {
        try {
            movePhotos(albumId, ids, targetId)
        } catch (e: GalleryException) {
            // The photos may have moved while only the answer got lost. Asking again tells.
            if (!e.problem.isTemporary) throw e
            delay(1_000)
            movePhotos(albumId, ids, targetId)
        }
    } catch (e: GalleryException) {
        // The answer is about the albums, not about these photos.
        if ((e.problem as? Problem.Failed)?.status in listOf(400, 403, 404)) throw HopelessException(e.problem)
        throw e
    }
}

/** @param photos the chosen photos as the user sees them. */
fun GallerySource.tagging(albumId: String, photos: List<Photo>, add: List<String>, remove: List<String>): BulkWork {
    val known = photos.associateBy(Photo::id)
    return { ids -> ids.associateWith { id -> settle { retag(albumId, known[id], add, remove) } } }
}

private const val MAX_TAG_ATTEMPTS = 3

private suspend fun GallerySource.retag(albumId: String, photo: Photo?, add: List<String>, remove: List<String>): PhotoOutcome {
    var description = photo?.description ?: return PhotoOutcome.Skipped(SkipReason.Gone)
    var attempt = 1
    while (true) {
        val tags = changeTags(description.tags, add, remove) ?: return PhotoOutcome.Skipped(SkipReason.TooManyTags)
        if (tags == description.tags) return PhotoOutcome.Done
        try {
            describePhoto(albumId, photo.id, description.copy(tags = tags))
            return PhotoOutcome.Done
        } catch (e: GalleryException) {
            // Somebody else saved first. Change their version instead of replacing it.
            val latest = (e.problem as? Problem.DescriptionChanged)?.latest
            if (latest == null || attempt++ == MAX_TAG_ATTEMPTS) throw e
            description = latest
        }
    }
}
