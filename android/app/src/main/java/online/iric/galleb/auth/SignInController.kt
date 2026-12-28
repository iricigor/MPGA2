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
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.sampleGallery

/** The fictional user of the demo. No sign-in service knows this account. */
val demoAccount = Account("demo", "Demo Admin", "demo.admin@example.com", imageUrl = null, linkedProviders = emptyList())

data class SessionState(
    val status: AuthStatus = AuthStatus.Loading,
    val progress: Progress? = null,
    val notice: Notice? = null,
    /** The provider last used to sign in, while the app keeps running. */
    val provider: Provider? = null,
    /** The open demo, which replaces every other page. It ends on logout, or when the app closes. */
    val demo: DemoGallery? = null,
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
 * @param films reads a picture of the demo's film album.
 */
class SignInController(
    private val authentication: Authentication,
    private val scope: CoroutineScope,
    private val films: (String) -> ByteArray,
) {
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

    /** Leaves the demo without touching the sign-in service, or else signs out. */
    fun signOut() {
        if (_state.value.demo != null) {
            closeDemo()
        } else {
            launch(SessionState.Progress.SigningOut) {
                endSession()
                null
            }
        }
    }

    /** Opens a new demo, without changes from earlier ones. Needs no sign-in service. */
    fun openDemo() = _state.update { if (it.progress == null) it.copy(notice = null, demo = newDemo()) else it }

    fun closeDemo() = _state.update { it.copy(demo = null) }

    /** Opens the demo only once nobody is signed in any more. */
    fun signOutAndOpenDemo() = launch(SessionState.Progress.SigningOut) {
        if (endSession()) _state.update { it.copy(demo = newDemo()) }
        null
    }

    private suspend fun endSession(): Boolean {
        authentication.signOut()
        return awaitStatus { it !is AuthStatus.SignedIn }
    }

    private fun newDemo() = sampleGallery(demoAccount.name, demoAccount.email, films = films)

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
