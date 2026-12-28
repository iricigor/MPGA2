package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit

/** An entry tells about at most this many photos with a picture. */
private const val SHOWN_PHOTOS = 4

/** Photos that the user moves one after another within this time belong together. */
private val TOGETHER: Duration = Duration.ofMinutes(10)

/** The activity of the demo, which exists in memory only and follows the rules of the gallery service. */
internal class ActivityLog(private val self: Uploader) {
    /** The entries of each album, the latest first. They keep all their photos, because some may be deleted later. */
    private val albums = mutableMapOf<String, List<ActivityEntry>>()
    private val seen = mutableMapOf<String, Instant>()

    /** The entry of every upload, because its photos arrive one by one. */
    private val uploads = mutableMapOf<Pair<String, String>, String>()
    private var lastId = 0

    /** @param entry tells what the user of the demo just did. */
    fun add(albumId: String, entry: ActivityEntry): ActivityEntry {
        val entries = albums[albumId].orEmpty()
        val last = entries.firstOrNull()
        val now = Instant.now().truncatedTo(ChronoUnit.MILLIS)
        val at = if (last == null) now else maxOf(now, last.moment.plusMillis(1))
        if (last != null && last.isMoveLike(entry) && Duration.between(last.moment, at) <= TOGETHER) {
            val merged = last.copy(
                at = at.toString(), photoIds = entry.photoIds + last.photoIds, count = last.count + entry.count,
                otherAlbum = entry.otherAlbum,
            )
            albums[albumId] = listOf(merged) + entries.drop(1)
            return merged
        }
        val added = entry.copy(at = at.toString(), id = (++lastId).toString())
        albums[albumId] = listOf(added) + entries
        return added
    }

    fun addUpload(albumId: String, batch: String, photoId: String) {
        val known = uploads[albumId to batch]
        if (known == null) {
            uploads[albumId to batch] = add(albumId, ActivityEntry(ActivityType.PhotosAdded, self, photoIds = listOf(photoId))).id
        } else {
            albums[albumId] = albums[albumId].orEmpty().map { if (it.id == known) it.copy(photoIds = it.photoIds + photoId) else it }
        }
    }

    /** Replaces the activity of an album with prepared [entries], given oldest first. */
    fun replace(albumId: String, entries: List<ActivityEntry>) {
        albums[albumId] = entries.map { it.copy(id = (++lastId).toString()) }.reversed()
    }

    /** @param binned the photos of the recycle bin, which still count but are not shown. */
    fun read(albumId: String, shown: Set<String>, binned: Set<String>): ActivityPage {
        val entries = albums[albumId].orEmpty()
        return ActivityPage(
            entries.mapNotNull { entry ->
                val remaining = entry.photoIds.filter { it in shown || it in binned }
                when {
                    entry.photoIds.isEmpty() -> entry
                    remaining.isEmpty() -> null
                    else -> entry.copy(count = remaining.size, photoIds = remaining.filter { it in shown }.take(SHOWN_PHOTOS))
                }
            },
            latest = entries.firstOrNull()?.at.orEmpty(),
        )
    }

    /** Whether others did something since the user last looked. */
    fun isNew(albumId: String): Boolean = albums[albumId].orEmpty().any { entry ->
        !entry.actor.isSelf && seen[albumId].let { it == null || entry.moment > it }
    }

    fun see(albumId: String, latest: String) {
        val moment = Instant.parse(latest)
        seen[albumId] = seen[albumId]?.let { maxOf(it, moment) } ?: moment
    }

    fun remove(albumId: String) {
        albums -= albumId
        seen -= albumId
        uploads.keys.removeAll { it.first == albumId }
        albums.replaceAll { _, entries -> entries.map { if (it.otherAlbum?.id == albumId) it.copy(otherAlbum = null) else it } }
    }

    private val ActivityEntry.moment: Instant get() = Instant.parse(at)

    private fun ActivityEntry.isMoveLike(next: ActivityEntry) = type == next.type && actor.isSelf && type in MOVE_LIKE &&
        otherAlbum?.id == next.otherAlbum?.id

    private companion object {
        val MOVE_LIKE = setOf(
            ActivityType.PhotosBinned, ActivityType.PhotosRestored, ActivityType.PhotosMovedOut, ActivityType.PhotosMovedIn,
        )
    }
}
