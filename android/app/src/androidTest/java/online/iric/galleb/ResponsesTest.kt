package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** A Reader responds to photos of an album. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class ResponsesTest {
    init {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        // The rule opens the app before the test begins.
        app.connect(FakeSignIn(), FakeGallery(photoCount = 3, role = "Reader", responses = FakeResponses()))
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun reactsAndSeesWhoReacted() {
        openInformation()
        waitForDescription("Like, 1 person")
        compose.onNodeWithContentDescription("Like, 1 person").performScrollTo().assertIsOff().performClick()
        waitForDescription("Like, 2 people")
        compose.onNodeWithContentDescription("Like, 2 people").assertIsOn()

        compose.onNodeWithContentDescription("Celebrate").performClick()
        waitForDescription("Celebrate, 1 person")
        compose.onNodeWithContentDescription("Celebrate, 1 person").assertIsOn()
        compose.onNodeWithContentDescription("Like, 1 person").assertIsOff()
        compose.onNodeWithText("Who reacted").performScrollTo().performClick()
        compose.onNode(hasText("You") and hasContentDescription("Celebrate")).performScrollTo().assertIsDisplayed()
        compose.onNode(hasText("Ana Kova") and hasContentDescription("Like")).performScrollTo().assertIsDisplayed()

        compose.onNodeWithContentDescription("Celebrate, 1 person").performScrollTo().performClick()
        waitForDescription("Celebrate")
        compose.onNodeWithContentDescription("Close").performClick()
        waitForDescription("1 reaction, 1 comment")
    }

    @Test
    fun writesEditsAndDeletesAComment() {
        openInformation()
        waitFor("What a view!")
        compose.onNodeWithContentDescription("Delete the comment by Ana Kova").assertDoesNotExist()
        compose.onNodeWithText("Post").performScrollTo().performClick()
        waitFor("Write a comment first.")
        compose.onNodeWithText("Add a comment").performScrollTo().performTextInput("<b>Hi</b>")
        compose.onNodeWithText("Post").performScrollTo().performClick()
        waitFor("Comment posted.")
        compose.onNode(hasText("<b>Hi</b>") and !hasSetTextAction()).performScrollTo().assertIsDisplayed()

        compose.onNodeWithContentDescription("Edit your comment").performScrollTo().performClick()
        waitFor("Edit comment")
        compose.onNodeWithText("Edit comment").performTextReplacement("Hello")
        compose.onNodeWithText("Save").performScrollTo().performClick()
        waitFor("Comment saved.")
        waitFor("Edited", substring = true)
        compose.onNodeWithText("Hello").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Close").performClick()
        waitForDescription("1 reaction, 2 comments")

        openInformation()
        waitForDescription("Delete your comment")
        compose.onNodeWithContentDescription("Delete your comment").performScrollTo().performClick()
        waitFor("Delete comment?")
        compose.onNode(hasText("Delete") and hasAnyAncestor(isDialog())).performClick()
        waitFor("Comment deleted.")
        compose.onNodeWithText("Hello").assertDoesNotExist()
        compose.onNodeWithText("What a view!").assertExists()
    }

    @Test
    fun keepsTheCommentAboveTheKeyboard() {
        openInformation()
        waitFor("Add a comment")
        compose.onNodeWithText("Add a comment").performScrollTo().performClick()
        val window = compose.activity.window.decorView
        fun keyboard() = ViewCompat.getRootWindowInsets(window)?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
        val hasKeyboard = runCatching { compose.waitUntil(5_000) { keyboard() > 0 } }.isSuccess
        assumeTrue("This device shows no keyboard on its screen.", hasKeyboard)
        compose.waitUntil(TIMEOUT) { bottomOf("Post") <= window.height - keyboard() }
        compose.onNodeWithText("Add a comment").assertIsDisplayed().performTextInput("Typed with the keyboard open")
        compose.onNodeWithText("Post").assertIsDisplayed().performClick()
        waitFor("Comment posted.")
        compose.waitUntil(TIMEOUT) { bottomOf("Post") <= window.height - keyboard() }
        assertTrue(keyboard() > 0)
    }

    private fun bottomOf(text: String) =
        compose.onNodeWithText(text).fetchSemanticsNode().let { it.positionInWindow.y + it.size.height }

    private fun openInformation() {
        val album = hasText("Summer in Split")
        val photo = hasContentDescription("IMG_1.jpg")
        compose.waitUntil(TIMEOUT) { listOf(album, photo).any { compose.onAllNodes(it).fetchSemanticsNodes().isNotEmpty() } }
        if (compose.onAllNodes(photo).fetchSemanticsNodes().isEmpty()) {
            compose.onNode(album).performClick()
            waitForDescription("IMG_1.jpg")
            compose.onNode(photo and hasContentDescription("1 reaction, 1 comment")).assertIsDisplayed()
        }
        compose.onNode(photo).performClick()
        waitFor("Photo 1 of 3", substring = true)
        if (compose.onAllNodes(hasText("Reactions")).fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithContentDescription("Photo information").performClick()
        }
        waitFor("Reactions")
    }

    private fun waitFor(text: String, substring: Boolean = false) =
        compose.waitUntilAtLeastOneExists(hasText(text, substring), TIMEOUT)

    private fun waitForDescription(text: String) = compose.waitUntilAtLeastOneExists(hasContentDescription(text), TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}