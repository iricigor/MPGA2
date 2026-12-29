package online.iric.galleb

import android.content.Context
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.ui.ViewSettings
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** An Admin connects the same person of two albums, corrects a photo of the other album and separates them again. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class ConnectTest {
    init {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery())
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun correctsAPhotoOfAConnectedAlbum() {
        openNora()
        connect()
        waitFor(hasText("4 photos · Sample weekend, Autumn in Šarac"))
        scrollTo(hasContentDescription("Chestnut woods.jpg")).performClick()
        // The oldest photo is the first.
        waitFor(hasText("Photo 1 of 4 · Nora · Autumn in Šarac"))
        compose.onNode(hasContentDescription("Close")).performClick()

        // The photo of the other album was somebody else.
        waitFor(hasText("Select"))
        scrollTo(hasText("Select")).performClick()
        scrollTo(hasContentDescription("Chestnut woods.jpg")).performClick()
        waitFor(hasText("1 selected"))
        chooseAction("This is someone else")
        waitFor(hasText("Who is in this photo instead of “Nora”?", substring = true))
        inDialog(hasSetTextAction()).performTextInput("Mia")
        inDialog(hasText("Save")).performClick()
        compose.waitUntilDoesNotExist(isDialog(), TIMEOUT)
        waitFor(hasText("“Mia” replaced “Nora” in 1 photo."))
        waitFor(hasText("3 photos · Sample weekend"))
    }

    @Test
    fun connectsAndSeparates() {
        openNora()
        connect()
        scrollTo(hasText("Not the same person")).performClick()
        waitFor(hasText("“Nora” in “Sample weekend” and “Nora” in “Autumn in Šarac” will no longer be connected."))
        inDialog(hasText("Separate")).performClick()
        waitFor(hasText("“Nora” in “Sample weekend” is no longer connected."))
        waitFor(hasText("3 photos · Sample weekend"))
        compose.waitUntilDoesNotExist(hasText("Not the same person"), TIMEOUT)
    }

    @Test
    fun remembersThatNamesakesAreDifferentPeople() {
        openFaces()
        scrollTo(hasText("Is this the same Nora?"))
        scrollTo(hasText("Only the names are the same. Their faces could not be compared."))
        scrollTo(hasContentDescription("No, “Nora” is not the same person")).performClick()
        compose.waitUntilDoesNotExist(hasText("Is this the same Nora?"), TIMEOUT)
    }

    private fun openNora() {
        openFaces()
        scrollTo(hasText("Nora") and hasText("3 photos")).performClick()
        waitFor(hasText("3 photos · Sample weekend"))
    }

    private fun openFaces() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        scrollTo(hasText("Sample weekend")).performClick()
        waitFor(hasText("Slideshow"))
        scrollTo(hasText("Faces") and isTab).performScrollTo().performClick()
    }

    private fun connect() {
        scrollTo(hasText("Connect with another album")).performClick()
        waitFor(hasText("People in other albums"))
        inDialog(hasScrollToIndexAction()).performScrollToNode(hasText("Nora") and hasText("Autumn in Šarac"))
        inDialog(hasText("Nora") and hasText("Autumn in Šarac")).performClick()
        inDialog(hasText("Connect") and hasClickAction()).performClick()
        waitFor(hasText("“Nora” is now connected with “Nora” in Autumn in Šarac."))
    }

    /** On a narrow screen the action is in the menu. */
    private fun chooseAction(name: String) {
        if (compose.onAllNodes(hasText(name)).fetchSemanticsNodes().isEmpty()) {
            compose.onNode(hasContentDescription("More actions")).performClick()
            waitFor(hasText(name))
        }
        compose.onNodeWithText(name).performClick()
    }

    private fun scrollTo(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(TIMEOUT) {
            runCatching { compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher) }.isSuccess
        }
        return compose.onNode(matcher)
    }

    private fun inDialog(matcher: SemanticsMatcher) = compose.onNode(matcher and hasAnyAncestor(isDialog()))

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val TIMEOUT = 15_000L
        val isTab = SemanticsMatcher("is a tab") { it.config.getOrNull(SemanticsProperties.Role) == Role.Tab }
    }
}
