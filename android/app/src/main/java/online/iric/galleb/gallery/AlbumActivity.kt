package online.iric.galleb.gallery

import java.time.Instant
import kotlinx.serialization.Serializable

/** @property key names the type in the gallery service. */
enum class ActivityType(val key: String) {
    PhotosAdded("photos-added"),
    PhotosBinned("photos-binned"),
    PhotosRestored("photos-restored"),
    PhotosMovedOut("photos-moved-out"),
    PhotosMovedIn("photos-moved-in"),
    MemberAdded("member-added"),
    MemberJoined("member-joined"),
    MemberRemoved("member-removed"),
    MemberRole("member-role"),
    AlbumRenamed("album-renamed"),
    AlbumDate("album-date"),
}

/** One thing that happened in an album. People may be nameless, for example after leaving. */
data class ActivityEntry(
    val type: ActivityType,
    val actor: Uploader,
    /** As an ISO instant. */
    val at: String = "",
    val id: String = "",
    /** The member an entry is about, unless that is the [actor]. */
    val person: Uploader? = null,
    /** How many photos an entry is about, also those in the recycle bin. */
    val count: Int = 0,
    /** A few of the photos, all of them currently in the album. */
    val photoIds: List<String> = emptyList(),
    val role: Role? = null,
    val previousRole: Role? = null,
    /** Whether a removed member had not signed in yet. */
    val wasInvited: Boolean = false,
    val title: String = "",
    val previousTitle: String = "",
    /** The new album date as yyyy-mm-dd, or empty when it was removed. */
    val date: String = "",
    /** The album that photos moved to or came from. Null when the user has no access to it. */
    val otherAlbum: AlbumName? = null,
)

@Serializable
data class AlbumName(val id: String, val title: String)

/**
 * What happened in an album, the latest first.
 *
 * @property cursor continues with older entries, if there are any.
 * @property latest tells how far the user has seen everything, see [GallerySource.markActivitySeen].
 */
data class ActivityPage(val entries: List<ActivityEntry>, val cursor: String? = null, val latest: String = "")

@Serializable
internal class ActivityPageJson(val items: List<ActivityJson>, val cursor: String? = null, val latest: String = "") {
    fun toPage() = ActivityPage(items.mapNotNull(ActivityJson::toEntry), cursor?.ifEmpty { null }, latest)
}

@Serializable
internal class ActivityJson(
    val id: String,
    val type: String,
    val at: String,
    val actor: Uploader,
    val person: Uploader? = null,
    val count: Int = 0,
    val photoIds: List<String> = emptyList(),
    val role: String? = null,
    val previousRole: String? = null,
    val invited: Boolean = false,
    val title: String = "",
    val previousTitle: String = "",
    val date: String = "",
    val album: AlbumName? = null,
) {
    init {
        Instant.parse(at)
    }

    /** @return null for a kind of entry that only newer versions of the app know. */
    fun toEntry(): ActivityEntry? {
        val known = ActivityType.entries.find { it.key == type } ?: return null
        return ActivityEntry(
            known, actor, at, id, person, count, photoIds, role.toRole(), previousRole.toRole(), invited, title, previousTitle, date,
            album,
        )
    }

    private fun String?.toRole() = Role.entries.find { it.name == this }
}

@Serializable
internal class SeenInput(val seen: String)
