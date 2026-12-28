package online.iric.galleb

import android.content.ClipboardManager
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.auth.AuthStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Activity and invitations in the demo, which has both from the start. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class AlbumActivityTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
    private val authentication = FakeSignIn()

    init {
        authentication.status.value = AuthStatus.SignedOut
        app.connect(authentication, FakeGallery())
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun showsActivityAndTakesTheMarkAway() {
        openDemo()
        compose.waitUntilAtLeastOneExists(hasContentDescription("New activity"), TIMEOUT)
        openAlbum()
        compose.onNodeWithContentDescription("New activity").assertExists()
        compose.onNodeWithText("Activity").performClick()
        compose.waitUntilDoesNotExist(hasContentDescription("New activity"), TIMEOUT)

        show("You added Mira Sample as Reader").assertIsDisplayed()
        show("Nora Sample renamed the album from “Weekend” to “Sample weekend”").assertIsDisplayed()
        show("Luka Sample added 2 photos").assertIsDisplayed()
        // The text can be on screen while the pictures below it are not.
        compose.onNodeWithContentDescription("Open Evening walk.jpg").performScrollTo().performClick()
        waitFor("Photo 4 of 6", substring = true)
        back()
        waitFor("Luka Sample added 2 photos")
        show("You added Nora Sample as Contributor").assertIsDisplayed()

        back()
        waitFor("Create album")
        compose.onNodeWithContentDescription("New activity").assertDoesNotExist()
    }

    @Test
    fun passesOnAndCancelsAnInvitation() {
        openDemo()
        openAlbum()
        compose.onNodeWithText("People").performClick()
        waitFor("Invited on", substring = true)
        compose.onNodeWithContentDescription("Remove Nora Sample").assertExists()
        compose.onNodeWithContentDescription("Remove Mira Sample").assertDoesNotExist()
        compose.onNodeWithContentDescription("Copy message for Mira Sample").performScrollTo().performClick()
        compose.waitForIdle()
        compose.runOnUiThread {
            val copied = app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString()
            assertTrue(copied, copied.startsWith("Hi Mira Sample,\n\nI added you to the album “Sample weekend” on Galleb."))
            assertTrue(copied, copied.contains("sign in as mira@example.com:\nhttps://"))
        }

        compose.onNodeWithContentDescription("Cancel invitation for Mira Sample").performScrollTo().performClick()
        waitFor("Cancel the invitation for Mira Sample?")
        compose.onNodeWithText("Keep").performClick()
        compose.onNodeWithContentDescription("Cancel invitation for Mira Sample").performClick()
        waitFor("Cancel the invitation for Mira Sample?")
        compose.onNode(hasText("Cancel invitation") and hasAnyAncestor(isDialog())).performClick()
        waitFor("Invitation for Mira Sample cancelled.")
        compose.waitUntilDoesNotExist(hasText("mira@example.com"), TIMEOUT)

        compose.onNodeWithText("Activity").performClick()
        waitFor("You cancelled the invitation for Mira Sample")
    }

    @Test
    fun offersBothWaysToAddSomebodyInOneRow() {
        openDemo()
        openAlbum()
        compose.onNodeWithText("People").performClick()
        waitFor("Add to several albums…")
        val one = compose.onNodeWithText("Add a person").assertIsDisplayed().getUnclippedBoundsInRoot()
        val several = compose.onNodeWithText("Add to several albums…").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(one.top, several.top)
        assertTrue("$one, $several", one.right < several.left)
    }

    private fun openDemo() {
        waitFor("Continue as demo admin")
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor("Sample weekend")
    }

    private fun openAlbum() {
        compose.onNodeWithText("Sample weekend").performClick()
        waitFor("People")
    }

    private fun show(text: String): SemanticsNodeInteraction {
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(text))
        return compose.onNodeWithText(text)
    }

    private fun back() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitFor(text: String, substring: Boolean = false) =
        compose.waitUntilAtLeastOneExists(hasText(text, substring), TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}