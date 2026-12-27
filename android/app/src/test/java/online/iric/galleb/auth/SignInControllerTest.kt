package online.iric.galleb.auth

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.auth.SessionState.Notice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SignInControllerTest {
    private val user = AuthStatus.SignedIn(Account("user", "Ada", "ada@example.com", null, emptyList()))
    private val authentication = FakeAuthentication()

    @Test
    fun `remembers the provider after signing in`() = runTest {
        val controller = start(AuthStatus.SignedOut)
        authentication.onSignIn = {
            authentication.status.value = user
            SignInResult.Completed
        }
        controller.signIn(Provider.Google)
        runCurrent()
        assertEquals(SessionState(user, provider = Provider.Google), controller.state.value)
    }

    @Test
    fun `explains why the user is still signed out`() = runTest {
        val controller = start(AuthStatus.SignedOut)
        for ((result, notice) in listOf(
            SignInResult.Cancelled to null,
            SignInResult.Offline to Notice.Offline,
            SignInResult.Failed("Access denied") to Notice.Failed("Access denied"),
            // Clerk reports success, but no session follows.
            SignInResult.Completed to Notice.Incomplete,
        )) {
            authentication.onSignIn = { result }
            controller.signIn(Provider.Microsoft)
            advanceTimeBy(4.seconds)
            assertEquals(SessionState(AuthStatus.SignedOut, notice = notice), controller.state.value)
        }
    }

    @Test
    fun `opens the browser once`() = runTest {
        val controller = start(AuthStatus.SignedOut)
        var count = 0
        authentication.onSignIn = {
            count++
            awaitCancellation()
        }
        controller.signIn(Provider.Google)
        controller.signIn(Provider.Microsoft)
        runCurrent()
        assertEquals(1, count)
        assertEquals(SessionState.Progress.SigningIn, controller.state.value.progress)
    }

    @Test
    fun `explains a session that ended by itself, but not signing out`() = runTest {
        val controller = start(user)
        authentication.status.value = AuthStatus.SignedOut
        runCurrent()
        assertEquals(Notice.SessionEnded, controller.state.value.notice)

        authentication.status.value = user
        runCurrent()
        assertNull(controller.state.value.notice)
        controller.signOut()
        runCurrent()
        assertEquals(SessionState(AuthStatus.SignedOut), controller.state.value)
    }

    private fun TestScope.start(status: AuthStatus): SignInController {
        authentication.status.value = status
        return SignInController(authentication, backgroundScope).also { runCurrent() }
    }

    private class FakeAuthentication : Authentication {
        override val status = MutableStateFlow<AuthStatus>(AuthStatus.Loading)
        var onSignIn: suspend () -> SignInResult = { SignInResult.Completed }

        override suspend fun signIn(provider: Provider) = onSignIn()

        override suspend fun signOut() {
            status.value = AuthStatus.SignedOut
        }

        override fun retry() = Unit

        override suspend fun token(fresh: Boolean) = null
    }
}
