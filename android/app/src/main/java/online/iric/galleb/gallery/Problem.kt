package online.iric.galleb.gallery

/** Why the gallery could not be read. */
sealed interface Problem {
    /** The gallery API or the sign-in service could not be reached. */
    data object Offline : Problem

    /** The user is not a member of any album. */
    data object NoAccess : Problem

    /** The gallery API did not accept the session. */
    data class SignedOut(val message: String?) : Problem

    /** @property code tells some reasons apart. */
    data class Failed(val status: Int, val message: String?, val code: String? = null) : Problem

    /** Someone else changed the caption or the tags in the meantime. */
    data class DescriptionChanged(val latest: Description) : Problem

    data object InvalidResponse : Problem

    /** Whether albums and photos shown before the problem may stay visible. */
    val isTemporary: Boolean
        get() = when (this) {
            Offline, InvalidResponse -> true
            NoAccess, is SignedOut, is DescriptionChanged -> false
            is Failed -> status == 408 || status == 429 || status >= 500
        }
}

class GalleryException(val problem: Problem, cause: Throwable? = null) : Exception(problem.toString(), cause)
