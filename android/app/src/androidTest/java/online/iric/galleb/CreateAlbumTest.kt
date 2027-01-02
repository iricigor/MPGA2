package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.ui.ViewSettings
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class CreateAlbumTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
    private val gallery = FakeGallery()
    private val authentication = FakeSignIn()

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(authentication, gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun keepsCreateAlbumWhenReturningToAnUnchangedList() {
        waitFor("Create album")
        repeat(2) {
            compose.onNodeWithText("Summer in Split").performScrollTo().performClick()
            waitFor("Slideshow")
            val started = CountDownLatch(1)
            val finish = CountDownLatch(1)
            gallery.beforeAnswer = { chain ->
                if (chain.request().url.encodedPath == "/api/albums") {
                    started.countDown()
                    check(finish.await(10, TimeUnit.SECONDS)) { "Album refresh was not released." }
                }
            }
            try {
                compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
                compose.waitUntil(TIMEOUT) { started.count == 0L }
                compose.onNodeWithText("Create album").assertIsDisplayed()
            } finally {
                finish.countDown()
                gallery.beforeAnswer = {}
            }
            compose.waitForIdle()
            compose.onNodeWithText("Create album").assertIsDisplayed()
        }
    }

    @Test
    fun keepsCreateFirstAlbumDuringRefreshAndObservesRevocation() {
        waitFor("Create album")
        gallery.onlyAnswer = FakeGallery.Answer(200, """{"items":[],"canCreate":true}""")
        refresh()
        waitFor("Create your first album")
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        gallery.beforeAnswer = {
            started.countDown()
            check(finish.await(10, TimeUnit.SECONDS)) { "Album refresh was not released." }
        }
        try {
            refresh()
            compose.waitUntil(TIMEOUT) { started.count == 0L }
            compose.onNodeWithText("Create your first album").assertIsDisplayed()
        } finally {
            finish.countDown()
            gallery.beforeAnswer = {}
        }
        compose.waitForIdle()
        compose.onNodeWithText("Create your first album").assertIsDisplayed()
        gallery.onlyAnswer = FakeGallery.Answer(200, """{"items":[],"canCreate":false}""")
        refresh()
        compose.waitUntilDoesNotExist(hasText("Create your first album"), TIMEOUT)
    }

    @Test
    fun doesNotKeepThePreviousAccountsPermission() {
        waitFor("Create album")
        gallery.beforeAnswer = { chain ->
            if (chain.request().url.encodedPath == "/api/albums") {
                gallery.onlyAnswer = FakeGallery.Answer(200, """{"items":[],"canCreate":false}""")
            }
        }
        compose.runOnIdle {
            authentication.status.value = AuthStatus.SignedIn(
                Account("reader", "Reader", "reader@example.com", null, emptyList(), firstName = "Reader"),
            )
        }
        waitFor("Albums")
        compose.waitUntilDoesNotExist(hasText("Create album"), TIMEOUT)
        compose.onNodeWithText("Create your first album").assertDoesNotExist()
    }

    private fun refresh() {
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("Settings").performClick()
        waitFor("Date format")
        compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
    }

    private fun waitFor(text: String) = compose.waitUntilExactlyOneExists(hasText(text), TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
