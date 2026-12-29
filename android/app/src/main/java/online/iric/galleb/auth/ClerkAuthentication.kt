package online.iric.galleb.auth

import android.content.Context
import com.clerk.api.Clerk
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.network.serialization.shortErrorMessageOrNull
import com.clerk.api.session.GetTokenOptions
import com.clerk.api.session.Session
import com.clerk.api.sso.OAuthProvider
import com.clerk.api.sso.SSOCancellationException
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

/** Signs in with the same Clerk accounts as the website. */
class ClerkAuthentication(context: Context, publishableKey: String, scope: CoroutineScope) : Authentication {
    init {
        Clerk.initialize(context, publishableKey)
    }

    override val status: StateFlow<AuthStatus> =
        combine(Clerk.isInitialized, Clerk.initializationError, Clerk.sessionFlow) { isInitialized, error, _ ->
            // Clerk restores the session before it reports being initialized. Reading the current session
            // here, not the combined value, keeps a returning user from briefly seeing the start page.
            val account = account()
            when {
                isInitialized && account != null -> AuthStatus.SignedIn(account)
                isInitialized -> AuthStatus.SignedOut
                error != null -> AuthStatus.Unavailable
                else -> AuthStatus.Loading
            }
        }.stateIn(scope, SharingStarted.Eagerly, AuthStatus.Loading)

    override suspend fun signIn(provider: Provider): SignInResult {
        val clerkProvider = when (provider) {
            Provider.Microsoft -> OAuthProvider.MICROSOFT
            Provider.Google -> OAuthProvider.GOOGLE
        }
        return when (val result = Clerk.auth.signInWithOAuth(clerkProvider)) {
            is ClerkResult.Success -> SignInResult.Completed
            is ClerkResult.Failure -> {
                val cause = result.throwable
                when {
                    cause is IOException -> SignInResult.Offline
                    cause is SSOCancellationException && cause.message == CANCELLED -> notSignedIn()
                    else -> SignInResult.Failed(result.shortErrorMessageOrNull() ?: cause?.message)
                }
            }
        }
    }

    /**
     * Clerk calls a sign-in cancelled even when the provider or Clerk itself refused it. The reason is then in
     * the sign-in. There is none when the user closed the browser.
     */
    private fun notSignedIn(): SignInResult {
        val error = Clerk.auth.currentSignIn?.firstFactorVerification?.error ?: return SignInResult.Cancelled
        return SignInResult.Failed(error.message)
    }

    override suspend fun signOut() {
        // Clerk ends the session on this device even when the request fails.
        Clerk.auth.signOut()
    }

    override fun retry() {
        Clerk.reinitialize()
    }

    override suspend fun token(fresh: Boolean): String? =
        when (val result = Clerk.auth.getToken(GetTokenOptions(skipCache = fresh))) {
            is ClerkResult.Success -> result.value
            // Clerk drops a session that it rejects. One that remains only failed to get a token for now.
            is ClerkResult.Failure ->
                if (account() == null) null else throw IOException("Clerk did not issue a token.", result.throwable)
        }

    /** Null without a session that can use the gallery. A pending one cannot. */
    private fun account(): Account? {
        val session = Clerk.sessionFlow.value?.takeIf { it.status == Session.SessionStatus.ACTIVE }
        val user = session?.user ?: return null
        return Account(
            id = user.id,
            name = listOfNotNull(user.firstName, user.lastName).joinToString(" ").trim(),
            email = user.primaryEmailAddress?.emailAddress.orEmpty(),
            imageUrl = user.imageUrl,
            linkedProviders = user.externalAccounts.orEmpty().map { it.provider },
            firstName = firstNameOf(user.firstName, user.lastName),
        )
    }

    private companion object {
        /** Clerk's text for returning from the browser without a session. Any other text is a reason. */
        const val CANCELLED = "Authentication cancelled"
    }
}
