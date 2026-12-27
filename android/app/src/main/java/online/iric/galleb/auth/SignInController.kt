package online.iric.galleb.auth

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data class SessionState(
    val status: AuthStatus = AuthStatus.Loading,
    val progress: Progress? = null,
    val notice: Notice? = null,
    /** The provider last used to sign in, while the app keeps running. */
    val provider: Provider? = null,
) {
    enum class Progress { SigningIn, SigningOut }

    /** Why the user is on the start page again. */
    sealed interface Notice {
        data object SessionEnded : Notice

        data object Incomplete : Notice

        data object Offline : Notice

        data class Failed(val message: String?) : Notice
    }
}

/**
 * Runs sign-in and sign-out, and tells the screens about the session.
 *
 * @param scope outlives the screens, because the browser covers the app while the user signs in.
 */
class SignInController(private val authentication: Authentication, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(SessionState())
    val state: StateFlow<SessionState> = _state.asStateFlow()

    init {
        scope.launch {
            authentication.status.collect { status -> _state.update { it.with(status) } }
        }
    }

    fun signIn(provider: Provider) = launch(SessionState.Progress.SigningIn) {
        when (val result = authentication.signIn(provider)) {
            SignInResult.Completed ->
                if (awaitStatus { it is AuthStatus.SignedIn }) {
                    _state.update { it.copy(provider = provider) }
                    null
                } else {
                    SessionState.Notice.Incomplete
                }
            SignInResult.Cancelled -> null
            SignInResult.Offline -> SessionState.Notice.Offline
            is SignInResult.Failed -> SessionState.Notice.Failed(result.message)
        }
    }

    fun signOut() = launch(SessionState.Progress.SigningOut) {
        authentication.signOut()
        awaitStatus { it !is AuthStatus.SignedIn }
        null
    }

    fun retry() = authentication.retry()

    private fun launch(progress: SessionState.Progress, action: suspend () -> SessionState.Notice?) {
        if (_state.value.progress != null) return
        _state.update { it.copy(progress = progress, notice = null) }
        scope.launch {
            val notice = action()
            _state.update { it.with(authentication.status.value).copy(progress = null, notice = notice) }
        }
    }

    /** Waits briefly for a finished sign-in or sign-out to show in the status, so that no wrong page flashes. */
    private suspend fun awaitStatus(expected: (AuthStatus) -> Boolean): Boolean =
        withTimeoutOrNull(3.seconds) { authentication.status.first(expected) } != null

    private fun SessionState.with(new: AuthStatus): SessionState {
        val ended = status is AuthStatus.SignedIn && new == AuthStatus.SignedOut
        return copy(
            status = new,
            notice = when {
                new is AuthStatus.SignedIn -> null
                ended && progress != SessionState.Progress.SigningOut -> SessionState.Notice.SessionEnded
                else -> notice
            },
        )
    }
}
