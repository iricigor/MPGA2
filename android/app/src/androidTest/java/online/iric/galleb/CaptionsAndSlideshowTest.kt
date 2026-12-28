package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.ui.ViewSettings
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** In the demo, which has captions, tags and a favorite already. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class CaptionsAndSlideshowTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery())
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun describesAPhotoAndSuggestsTagsOfTheAlbum() {
        openPhoto("Evening walk.jpg", 4)
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor(hasText("Add caption and tags"))
        compose.onNodeWithText("Add caption and tags").performScrollTo().performClick()
        waitFor(hasText("Hills"))
        compose.onNodeWithText("Caption").performTextInput("The long way back.")
        compose.onNodeWithText("Tags").performTextInput("dusk,sun")
        waitFor(hasText("dusk"))
        compose.onNodeWithText("Sunrise").performClick()
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Edit caption and tags"))
        waitFor(hasText("The long way back."))
        compose.onNodeWithContentDescription("Tags: dusk, Sunrise").performScrollTo().assertIsDisplayed()

        compose.onNodeWithText("Edit caption and tags").performScrollTo().performClick()
        compose.onAllNodesWithText("The long way back.")[1].performTextReplacement("Forget this.")
        compose.onNodeWithText("Cancel").performClick()
        waitFor(hasText("The long way back."))
    }

    @Test
    fun collectsFavorites() {
        openPhoto("Pine ridge.jpg", 3)
        compose.onNodeWithContentDescription("Add to your favorites").performClick()
        waitFor(hasContentDescription("Remove from your favorites"))
        goBack()
        waitFor(hasText("People"))

        compose.onNodeWithContentDescription("Menu").performClick()
        val item = hasText("Favorites") and hasAnyAncestor(hasScrollToIndexAction())
        waitFor(item)
        compose.onNode(item).performClick()
        waitFor(hasText("2 photos from 1 album", substring = true))
        compose.onNodeWithContentDescription("Lakeside.jpg").performClick()
        waitForPhoto(2, 2)
        compose.onNodeWithContentDescription("Remove from your favorites").performClick()
        waitFor(hasContentDescription("Add to your favorites"))
        goBack()
        waitFor(hasText("1 photo from 1 album", substring = true))
        compose.onNodeWithContentDescription("Lakeside.jpg").assertDoesNotExist()

        compose.onNodeWithContentDescription("Pine ridge.jpg").performClick()
        waitForPhoto(1, 1)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Show in album").performClick()
        waitForPhoto(3, SAMPLES)
    }

    @Test
    fun playsASlideshow() {
        openAlbum()
        compose.onNodeWithText("Slideshow").performScrollTo().performClick()
        waitFor(hasText("Exit slideshow"))
        compose.onNodeWithContentDescription("3 seconds per photo").performClick()
        // Goes on by itself, and the buttons leave the photos alone.
        compose.waitUntilDoesNotExist(hasText("Exit slideshow"), TIMEOUT)
        waitFor(isShown("Morning hills.jpg"))
        compose.onNodeWithContentDescription("Morning hills.jpg").performTouchInput { click() }
        waitFor(hasContentDescription("Pause"))
        compose.onNodeWithContentDescription("Pause").performClick()
        waitFor(hasContentDescription("Play"))

        // The way out goes to the photo, not out of the album.
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitFor(isShown("Pine ridge.jpg"))
        compose.onNodeWithText("Exit slideshow").performClick()
        waitForPhoto(3, SAMPLES)
        goBack()
        waitFor(hasText("People"))
    }

    @Test
    fun startsASlideshowWithThisPhotoAndEndsAfterTheLast() {
        openPhoto("Way home.jpg", SAMPLES)
        if (compose.onAllNodes(hasContentDescription("Slideshow")).fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithContentDescription("More").performClick()
            compose.onNode(hasText("Slideshow") and hasAnyAncestor(isPopup())).performClick()
        } else {
            compose.onNodeWithContentDescription("Slideshow").performClick()
        }
        waitFor(hasContentDescription("3 seconds per photo"))
        compose.onNodeWithContentDescription("3 seconds per photo").performClick()
        waitFor(hasText("That was the last photo."), 20_000)
        compose.onNodeWithContentDescription("Play").assertIsDisplayed()
        goBack()
        waitForPhoto(SAMPLES, SAMPLES)
    }

    /** The pages beside the photo exist too, but outside of the screen. */
    private fun isShown(name: String) = SemanticsMatcher("$name is on the screen") {
        hasContentDescription(name).matches(it) && it.boundsInRoot.width > 1f
    }

    private fun openAlbum() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        compose.onNodeWithText("Sample weekend").performClick()
        waitFor(hasText("Slideshow"))
    }

    private fun openPhoto(name: String, position: Int) {
        openAlbum()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasContentDescription(name))
        compose.onNodeWithContentDescription(name).performClick()
        waitForPhoto(position, SAMPLES)
    }

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitForPhoto(number: Int, total: Int) = waitFor(hasText("Photo $number of $total", substring = true))

    private fun waitFor(matcher: SemanticsMatcher, timeout: Long = TIMEOUT) = compose.waitUntilAtLeastOneExists(matcher, timeout)

    private companion object {
        const val SAMPLES = 6
        const val TIMEOUT = 10_000L
    }
}
