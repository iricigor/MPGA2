package online.iric.galleb.gallery

import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import online.iric.galleb.recognition.RecognitionRules

enum class Role { Admin, Contributor, Reader }

/** @property details null when the user is not a member, who may only see the title. */
data class Album(val id: String, val title: String, val details: AlbumDetails?, val alias: String? = null)

data class AlbumDetails(
    val role: Role,
    val description: String,
    val location: String,
    val date: LocalDate?,
    val photoCount: Int,
    val coverPhotoId: String?,
    val etag: String = "",
    /** When the album was made, as an ISO instant. Older albums have none. */
    val createdAt: String? = null,
    /** The cover photo, once it is known. It dates an album that has no date of its own. */
    val cover: Photo? = null,
    /** How long deleted photos can be restored. Zero when the gallery service has no recycle bin yet. */
    val binDays: Int = 0,
    /** Null when the gallery service does not know reactions and comments yet. */
    val responses: ResponseRules? = null,
    /** How long the activity goes back. Zero when the gallery service records none yet. */
    val activityDays: Int = 0,
    /** Whether others did something since the user last looked at the activity. */
    val newActivity: Boolean = false,
    /** Null when the gallery service does not know people in photos yet. */
    val faces: FaceRules? = null,
    /** Null when the gallery service does not know face recognition yet. */
    val recognition: RecognitionRules? = null,
    /** Null when the gallery service does not offer photo search. */
    val photoSearch: PhotoSearchRules? = null,
    /** How many photos can move to another album at once. Zero when the gallery service cannot move photos yet. */
    val movePhotos: Int = 0,
    /** Whether the gallery service can edit photos. */
    val editPhotos: Boolean = false,
    /** Grows whenever the picture of the cover may have changed, because a photo of the album was edited. */
    val coverVersion: Int = 0,
    /** For how many photos one request gets the details. Zero when the gallery service has no short list of the photos yet. */
    val photoList: Int = 0,
) {
    fun coverImage(albumId: String): PhotoImage? = coverPhotoId?.let {
        PhotoImage(albumId, it, PhotoVariant.Thumbnail, version = if (coverVersion == 0) "" else "cover-$coverVersion")
    }
}

/**
 * How much is known about a photo. Its dates, sizes, place and tags are in the short list of the album, and all the rest
 * are details, which are loaded only for the photos that somebody looks at or does something with.
 */
enum class DetailsState {
    /** The details look as if they were empty, which must never be taken for an answer. */
    Missing,

    /** The details are from before the album was loaded again. They are shown until the latest ones arrive. */
    Outdated,
    Complete,
}

/** The dates are empty when there are none. See [photoDate] for the one to show. */
data class Photo(
    val id: String,
    val name: String,
    val canDelete: Boolean = false,
    val contentType: String? = null,
    /** Set by an album editor, as yyyy, yyyy-mm or yyyy-mm-dd. */
    val date: String = "",
    /** Recorded by the camera, starting with yyyy-mm-dd. */
    val captured: String = "",
    /** When the file was last changed, as an ISO instant. */
    val fileDate: String = "",
    /** As an ISO instant. */
    val uploadedAt: String = "",
    /** Zero when the size is not known. */
    val width: Int = 0,
    val height: Int = 0,
    /** Null for older photos, for which nobody was recorded. */
    val uploader: Uploader? = null,
    /** The SHA-256 of the file. Photos from before it was stored have none. */
    val digest: String = "",
    /** Null when the gallery service cannot store one yet. */
    val description: Description? = null,
    /** Whether the user marked it, which nobody else can see. Null when the gallery service has no favorites yet. */
    val isFavorite: Boolean? = null,
    val reactionCount: Int = 0,
    val commentCount: Int = 0,
    /** The size of the file in bytes, or zero when it is not known. */
    val size: Long = 0,
    /** Where the camera took it. Null when nobody recorded it. */
    val location: Coordinates? = null,
    /** The steps from the original to the picture that members see. Null when nobody edited the photo. */
    val edit: PhotoEdit? = null,
    /** Grows with every edit and revert, so that no outdated picture is shown. Null when the gallery service cannot edit. */
    val editVersion: Int? = null,
    /** The size of an edited photo as members see it. Zero for other photos. */
    val shownWidth: Int = 0,
    val shownHeight: Int = 0,
    val details: DetailsState = DetailsState.Complete,
    /** The tags of a photo whose [description] is not known yet. */
    val listedTags: List<String> = emptyList(),
) {
    val hasDetails: Boolean get() = details != DetailsState.Missing

    val tags: List<String> get() = description?.tags ?: listedTags

    fun image(albumId: String, variant: PhotoVariant) = PhotoImage(
        albumId, id, variant,
        // An edit never changes the others.
        version = if (variant == PhotoVariant.Thumbnail || variant == PhotoVariant.Preview) versionOf(editVersion) else "",
    )
}

/**
 * Whoever added a photo or responded to one, also after leaving the album.
 *
 * @property id is the same in every album.
 * @property imageUrl is empty when there is no picture.
 */
@Serializable
data class Uploader(val id: String, val name: String, val imageUrl: String = "", val isSelf: Boolean = false)

@Serializable
data class AlbumInput(val title: String, val description: String, val location: String, val date: String)

/**
 * Whoever has access to an album.
 *
 * @property isPending whether the person has not signed in since getting access.
 * @property addedAt is an ISO instant, or empty for members from before it was recorded.
 * @property previousRole is known only right after giving access to somebody who had it before. It is the same role if
 * only their name is new.
 */
@Serializable
data class Member(
    val id: String,
    val name: String,
    val email: String,
    val role: Role,
    val isSelf: Boolean,
    val etag: String,
    @SerialName("pending") val isPending: Boolean = false,
    val addedAt: String = "",
    val previousRole: Role? = null,
)

/** Null for someone who was invited without a name: the email address then stands in for it. */
val Member.knownName: String? get() = name.takeIf { it.isNotBlank() && !it.equals(email, ignoreCase = true) }

/** @property name may be empty. The name of the account then follows with the first sign-in. */
@Serializable
data class MemberInput(val name: String, val email: String, val role: Role)

@Serializable
data class Deletion(val cleanupPending: Boolean = false)

val Role.canEdit: Boolean get() = this == Role.Admin || this == Role.Contributor

data class PhotoDetails(
    val name: String,
    val contentType: String,
    val size: Long,
    val width: Int,
    val height: Int,
    /** Further labels and values read from the photo, such as the camera and GPS position. */
    val properties: List<Pair<String, String>>,
)

/** What tells the pictures of a photo apart in the caches. */
fun versionOf(editVersion: Int?): String = if (editVersion == null || editVersion == 0) "" else "$editVersion"

enum class PhotoVariant(val path: String) {
    Thumbnail("thumbnail"),
    Preview("preview"),

    /** The preview of the photo as it was before it was edited. */
    Unedited("unedited"),
    Original("original"),
}

/** One image of a photo. */
data class PhotoImage(
    val albumId: String,
    val photoId: String,
    val variant: PhotoVariant,
    /** Whether the photo is in the recycle bin of the album. */
    val isBinned: Boolean = false,
    /** Tells the pictures apart that an edited photo has over time. */
    val version: String = "",
) {
    /** Identifies the image in the memory cache. Deleting and restoring a photo does not change its images. */
    val cacheKey: String get() = "$albumId/$photoId/${variant.path}/$version"
}

/** A temporary address that gives access to one image, so it must never be logged or stored. */
class PhotoLink(val url: HttpUrl, val expires: Instant)
