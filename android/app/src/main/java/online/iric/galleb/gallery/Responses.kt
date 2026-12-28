package online.iric.galleb.gallery

import java.time.Instant
import kotlinx.serialization.Serializable

/**
 * What members of an album can do with its photos.
 *
 * @property reactions the emoji to choose from. The first is the like.
 */
@Serializable
data class ResponseRules(val reactions: List<String>, val commentLength: Int)

/** @property person null when nobody recorded a public name. */
@Serializable
data class Reaction(val reaction: String, val person: Uploader? = null)

/**
 * The reactions to one photo.
 *
 * @property mine the reaction of the user.
 * @property items everybody's, the oldest first.
 */
@Serializable
data class Reactions(val mine: String? = null, val items: List<Reaction> = emptyList())

/**
 * @property id sorts in the order in which comments were written.
 * @property createdAt as an ISO instant.
 * @property editedAt as an ISO instant, or empty when the comment was never changed.
 * @property author null when nobody recorded a public name.
 */
@Serializable
data class PhotoComment(
    val id: String,
    val text: String,
    val createdAt: String,
    val editedAt: String = "",
    val author: Uploader? = null,
    val canEdit: Boolean = false,
    val canDelete: Boolean = false,
) {
    init {
        Instant.parse(createdAt)
        if (editedAt.isNotEmpty()) Instant.parse(editedAt)
    }
}

/** @property cursor asks for the next comments, or is null after the last ones. */
@Serializable
data class CommentPage(val items: List<PhotoComment>, val cursor: String? = null)

/** The reactions to photos and the comments on them. Every failure is a [GalleryException]. */
interface PhotoResponses {
    suspend fun reactions(albumId: String, photoId: String): Reactions

    /** Replaces the reaction of the user, or removes it when [reaction] is null. */
    suspend fun react(albumId: String, photoId: String, reaction: String?): Reactions

    /** The oldest first. */
    suspend fun comments(albumId: String, photoId: String, cursor: String? = null): CommentPage

    /** @param requestId identifies the comment, so that trying again does not add it twice. */
    suspend fun addComment(albumId: String, photoId: String, text: String, requestId: String): PhotoComment

    suspend fun editComment(albumId: String, photoId: String, commentId: String, text: String): PhotoComment

    suspend fun deleteComment(albumId: String, photoId: String, commentId: String)
}
