package online.iric.galleb.auth

import java.io.IOException
import kotlinx.coroutines.flow.StateFlow

enum class Provider { Microsoft, Google }

data class Account(
    val id: String,
    val name: String,
    val email: String,
    val imageUrl: String?,
    /** The sign-in providers linked to the account, as Clerk names them: `google`, `oauth_microsoft`. */
    val linkedProviders: List<String>,
    /** The name to greet the user by. Empty when the profile has none. */
    val firstName: String = "",
)

/** The first name of a profile. Never made from the email address. */
fun firstNameOf(firstName: String?, lastName: String?): String {
    val name = firstName.orEmpty().trim()
    return when {
        '@' in name -> ""
        // Without a last name, the whole name may be in this field.
        lastName.isNullOrBlank() -> name.split(Regex("\\s+")).first()
        else -> name
    }
}

sealed interface AuthStatus {
    data object Loading : AuthStatus

    /** The sign-in service could not be reached, and nothing is known about an earlier session. */
    data object Unavailable : AuthStatus

    data object SignedOut : AuthStatus

    data class SignedIn(val account: Account) : AuthStatus
}

sealed interface SignInResult {
    data object Completed : SignInResult

    data object Cancelled : SignInResult

    data object Offline : SignInResult

    data class Failed(val message: String?) : SignInResult
}

interface Authentication {
    val status: StateFlow<AuthStatus>

    suspend fun signIn(provider: Provider): SignInResult

    suspend fun signOut()

    /** Tries again after [AuthStatus.Unavailable]. */
    fun retry()

    /**
     * Returns a token for the gallery API, or null when nobody is signed in.
     *
     * @param fresh asks for a new token instead of one that is still valid.
     * @throws IOException when the session exists but no token could be obtained for it.
     */
    suspend fun token(fresh: Boolean): String?
}
