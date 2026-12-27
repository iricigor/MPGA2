package online.iric.galleb.gallery

import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl

enum class Role { Admin, Contributor, Reader }

/** @property details null when the user is not a member, who may only see the title. */
data class Album(val id: String, val title: String, val details: AlbumDetails?)

data class AlbumDetails(
    val role: Role,
    val description: String,
    val location: String,
    val date: LocalDate?,
    val photoCount: Int,
    val coverPhotoId: String?,
    val etag: String = "",
)

@Serializable
data class Photo(val id: String, val name: String, val canDelete: Boolean = false, val contentType: String? = null)

@Serializable
data class AlbumInput(val title: String, val description: String, val location: String, val date: String)

@Serializable
data class Member(val id: String, val name: String, val email: String, val role: Role, val isSelf: Boolean, val etag: String)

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

enum class PhotoVariant(val path: String) {
    Thumbnail("thumbnail"),
    Preview("preview"),
    Original("original"),
}

/** One image of a photo. */
data class PhotoImage(val albumId: String, val photoId: String, val variant: PhotoVariant) {
    /** Identifies the image in the memory cache. */
    val cacheKey: String get() = "$albumId/$photoId/${variant.path}"
}

/** A temporary address that gives access to one image, so it must never be logged or stored. */
class PhotoLink(val url: HttpUrl, val expires: Instant)
