package online.iric.galleb

import android.content.Context
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** An Admin tags people in photos and tidies up the names. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class FacesTest {
    private val faces = FakeFaces()

    init {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        // The rule opens the app before the test begins.
        app.connect(FakeSignIn(), FakeGallery(photoCount = 3, faces = faces))
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun drawsMovesAndRemovesABox() {
        openPhoto(3)
        waitFor("Nobody is tagged yet.")
        compose.onNodeWithText("Tag people").performScrollTo().performClick()
        compose.waitUntilAtLeastOneExists(hasTestTag("face-layer"), TIMEOUT)
        // The third photo is wide and lies in the middle.
        val layer = compose.onNode(hasTestTag("face-layer"))
        layer.performTouchInput { swipe(center - Offset(40.dp.toPx(), 40.dp.toPx()), center + Offset(40.dp.toPx(), 40.dp.toPx())) }
        waitForDescription("New box")
        compose.onNode(hasSetTextAction()).performScrollTo().performTextInput("Mia")
        // On a phone the photo makes way for the keyboard, and comes back with the name on the box.
        if (opensKeyboard()) closeKeyboard()
        waitForDescription("Box of Mia")
        compose.onNodeWithText("Save").performScrollTo().performClick()
        waitFor("Mia added.")
        val drawn = areaOf("3")
        assertTrue("$drawn is not in the middle", drawn.number("x") < 0.5 && drawn.number("x") + drawn.number("width") > 0.5)

        // A tap opens the tag, dragging moves its box.
        layer.performTouchInput { click(center) }
        waitForDescription("Box of Mia")
        layer.performTouchInput { swipe(center, center + Offset(40.dp.toPx(), 0f)) }
        val steps = compose.onNodeWithContentDescription("Box of Mia").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnUiThread { steps.single { it.label == "Make larger" }.action() }
        compose.onNodeWithText("Save").performScrollTo().performClick()
        waitFor("Mia saved.")
        val moved = areaOf("3")
        assertTrue("$moved is not to the right of $drawn", moved.number("x") > drawn.number("x"))
        assertEquals(drawn.number("width") + 0.02, moved.number("width"), 0.001)

        compose.onNode(hasText("Mia") and hasClickAction()).performScrollTo().performClick()
        compose.onNodeWithText("Remove tag").performScrollTo().performClick()
        waitFor("Mia removed from this photo.")
        assertEquals(emptyList<Any>(), faces.on("3"))
    }

    @Test
    fun goesToTheNextPhotoWhileTheKeyboardIsOpen() {
        openPhoto(2)
        waitFor("Tag people")
        compose.onNodeWithText("Tag people").performScrollTo().performClick()
        compose.waitUntilAtLeastOneExists(hasTestTag("face-layer"), TIMEOUT)
        compose.onNode(hasSetTextAction()).performScrollTo().performClick()
        assumeTrue("This device shows no keyboard on its screen.", opensKeyboard())
        compose.onNodeWithContentDescription("Next photo").performScrollTo().performClick()
        waitFor("Photo 3 of 3", substring = true)
        compose.onNode(hasSetTextAction()).performScrollTo().performTextInput("Mia")
        compose.onNodeWithText("Save").performScrollTo().performClick()
        waitFor("Mia added.")
        assertEquals(listOf("Mia"), faces.on("3").map { it.first })
        assertEquals(listOf("Ana", "Ivo"), faces.on("2").map { it.first })
    }

    @Test
    fun namesSomebodyWithoutABoxAndOpensTheirPhotos() {
        openPhoto(3)
        waitFor("Tag people")
        compose.onNodeWithText("Tag people").performScrollTo().performClick()
        waitFor("People already tagged in this album")
        compose.onNode(hasText("Ana") and hasClickAction()).performScrollTo().performClick()
        waitFor("Ana added.")
        assertNull(faces.on("3").single().second)
        compose.onNodeWithText("Done").performScrollTo().performClick()
        waitFor("Tag people")
        compose.onNode(hasText("Ana") and hasClickAction()).performScrollTo().performClick()
        waitFor("3 photos · Summer in Split")
        scrollTo(hasContentDescription("IMG_2.jpg")).performClick()
        waitFor("Photo 2 of 3 · Ana · Summer in Split")
        compose.onNodeWithContentDescription("Close").performClick()
        waitFor("← Faces")
    }

    @Test
    fun renamesMergesAndDeletesPeople() {
        openFaces()
        scrollTo(hasText("Ivo") and hasText("1 photo")).performClick()
        waitFor("Rename")
        compose.onNodeWithText("Rename").performScrollTo().performClick()
        waitFor("Rename person")
        compose.onNode(hasSetTextAction() and hasAnyAncestor(isDialog())).performTextReplacement("Ivan")
        compose.onNode(hasText("Save") and hasAnyAncestor(isDialog())).performClick()
        waitFor("“Ivo” is now “Ivan”.")

        compose.onNodeWithText("Merge").performScrollTo().performClick()
        waitFor("“Ivan” is in 1 photo.")
        compose.onNode(hasText("Ana") and hasAnyAncestor(isDialog())).performScrollTo().performClick()
        waitFor(
            "1 photo of “Ivan” will show “Ana” instead, and “Ivan” will be gone from this album. " +
                "Photos in the recycle bin change too. This cannot be undone in one step: to separate them again, every photo has to be corrected.",
        )
        compose.onNode(hasText("Merge") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        waitFor("2 photos · Summer in Split")
        assertEquals(listOf("Ana", "Ana"), faces.on("2").map { it.first })

        compose.onNodeWithText("Delete person").performScrollTo().performClick()
        waitFor("Delete person?")
        compose.onNode(hasText("removed from 2 photos", substring = true)).assertExists()
        compose.onNode(hasText("Delete person") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        waitFor("Nobody is tagged in this album yet.")
        compose.onNodeWithText("“Ana” was removed from the photos.").assertExists()
        assertEquals(emptyList<Any>(), listOf("1", "2").flatMap(faces::on))
    }

    private fun areaOf(photo: String) = faces.on(photo).single().second!!

    private fun JsonObject.number(name: String) = getValue(name).jsonPrimitive.double

    private fun openFaces() {
        openAlbum()
        compose.onNode(hasText("Faces") and isTab).performScrollTo().performClick()
        scrollTo(hasText("Ana") and hasText("2 photos"))
    }

    private fun openPhoto(number: Int) {
        openAlbum()
        scrollTo(hasContentDescription("IMG_$number.jpg")).performClick()
        waitFor("Photo $number of 3", substring = true)
        if (compose.onAllNodes(hasText("People in this photo")).fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithContentDescription("Photo information").performClick()
        }
        waitFor("People in this photo")
        compose.onNodeWithText("People in this photo").performScrollTo().assertIsDisplayed()
    }

    private fun openAlbum() {
        waitFor("Summer in Split")
        compose.onNode(hasText("Summer in Split")).performClick()
        waitFor("Photos")
    }

    /** On a small screen, photos and people lie below the visible part, where the grid does not build them. */
    private fun scrollTo(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(TIMEOUT) {
            runCatching { compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher) }.isSuccess
        }
        return compose.onNode(matcher)
    }

    /**
     * Waits until the keyboard is open and the screen has made room for it. A tap before that misses, as everything moves.
     *
     * @return false when this device shows no keyboard on its screen.
     */
    private fun opensKeyboard(): Boolean {
        val window = compose.activity.window.decorView
        val isOpen = runCatching {
            compose.waitUntil(TIMEOUT) {
                ViewCompat.getRootWindowInsets(window)?.isVisible(WindowInsetsCompat.Type.ime()) == true
            }
        }.isSuccess
        // On a wide screen the photo stays next to the panel.
        val isWide = compose.activity.resources.configuration.screenWidthDp > 720
        if (isOpen && !isWide) compose.waitUntilDoesNotExist(hasTestTag("face-layer"), TIMEOUT)
        compose.waitForIdle()
        return isOpen
    }

    private fun closeKeyboard() = compose.runOnUiThread {
        val window = compose.activity.window
        WindowCompat.getInsetsController(window, window.decorView).hide(WindowInsetsCompat.Type.ime())
    }

    private fun waitFor(text: String, substring: Boolean = false) =
        compose.waitUntilAtLeastOneExists(hasText(text, substring), TIMEOUT)

    private fun waitForDescription(text: String) = compose.waitUntilAtLeastOneExists(hasContentDescription(text), TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
        val isTab = SemanticsMatcher("is a tab") { it.config.getOrNull(SemanticsProperties.Role) == Role.Tab }
    }
}
