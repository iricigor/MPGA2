package online.iric.galleb.gallery

import kotlinx.serialization.Serializable

/** Why the gallery could not be read. */
sealed interface Problem {
    /** The gallery API or the sign-in service could not be reached. */
    data object Offline : Problem

    /** The user is not a member of any album. */
    data object NoAccess : Problem

    /** The gallery API did not accept the session. */
    data class SignedOut(val message: String?) : Problem

    /**
     * @property code tells some reasons apart.
     * @property movedTo where the photo is now, if it moved to an album that the user can open.
     */
    data class Failed(val status: Int, val message: String?, val code: String? = null, val movedTo: PhotoPlace? = null) : Problem {
        val isMoved: Boolean get() = code == PHOTO_MOVED
    }

    /** Someone else changed the caption or the tags in the meantime. */
    data class DescriptionChanged(val latest: Description) : Problem

    /** Someone else edited or reverted the photo in the meantime. */
    data class PhotoEdited(val latest: Photo) : Problem

    data object InvalidResponse : Problem

    /** Whether albums and photos shown before the problem may stay visible. */
    val isTemporary: Boolean
        get() = when (this) {
            Offline, InvalidResponse -> true
            NoAccess, is SignedOut, is DescriptionChanged, is PhotoEdited -> false
            is Failed -> status == 408 || status == 429 || status >= 500
        }
}

internal const val PHOTO_MOVED = "photo_moved"
internal const val PHOTO_EDITED = "photo_edited"

/** The text cannot be searched for as it is. The message tells what to change. */
internal const val UNCLEAR_SEARCH = "unclear_search"
internal const val ALREADY_MEMBER = "already_member"

@Serializable
data class PhotoPlace(val albumId: String, val photoId: String)

class GalleryException(val problem: Problem, cause: Throwable? = null) : Exception(problem.toString(), cause)
