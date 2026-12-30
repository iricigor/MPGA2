package online.iric.galleb

import android.content.Context
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.ui.ViewSettings
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Photos that are found by what they show, and the setting of an album that allows it. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class PhotoGuessesTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    /** The first guess is not among the results for "IMG_2", but the second and the third are. */
    private val order = listOf(7, 20, 2, 30, 11, 5, 9, 14, 16, 17, 18, 19, 3, 1)

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
    }

    @get:Rule
    val compose = createEmptyComposeRule()

    private var activity: ActivityScenario<MainActivity>? = null

    @After
    fun close() {
        activity?.close()
    }

    private fun connect(guesses: FakeGuesses?, role: String = "Admin") =
        FakeGallery(photoCount = 30, role = role, guesses = guesses).apply { hasSearch = true }.also { gallery ->
            app.connect(FakeSignIn(), gallery)
            activity?.close()
            activity = ActivityScenario.launch(MainActivity::class.java)
            waitFor(hasText("Summer in Split"))
        }

    private fun FakeGallery.asked() = requests.count { it.url.encodedPath == "/api/photo-search" }

    @Test
    fun showsTheGuessesInTheirOrderAfterTheResults() {
        connect(FakeGuesses(order))
        search("IMG_2")
        waitFor(hasText("11 photos from 1 album"))
        waitFor(hasText(SHOW))
        compose.onNodeWithText(SHOW).performClick()
        waitFor(hasText(HEADING))
        compose.onNodeWithText(HEADING).assertIsDisplayed().assertIsFocused()
        scrollTo(hasText("12 photos"))

        scrollTo(hasContentDescription("IMG_7.jpg"))
        compose.onNodeWithContentDescription("IMG_7.jpg").performClick()
        waitForPhoto(1, 12)
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitForPhoto(2, 12)
        waitFor(hasContentDescription("IMG_20.jpg"))
        repeat(2) { compose.onNodeWithContentDescription("Next photo").performClick() }
        waitForPhoto(4, 12)
        goBack()
        waitFor(hasContentDescription("IMG_30.jpg"))
        compose.onNodeWithContentDescription("IMG_30.jpg").assertIsDisplayed()

        scrollTo(hasText("Show more"))
        compose.onNodeWithText("Show more").performClick()
        scrollTo(hasText("14 photos"))
        scrollTo(hasContentDescription("IMG_1.jpg"))
        assertTrue(compose.onAllNodes(hasText("Show more")).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun tellsAboutProblemsAndMissingPhotos() {
        val guesses = FakeGuesses(listOf(7)).apply {
            waiting = 2
            refusal = FakeGallery.Answer(503, """{"error":"Please try again later."}""")
        }
        connect(guesses)
        search("boat")
        waitFor(hasText("No photos found"))
        scrollTo(hasText("Looking at what is in the photos did not work. Please try again later."))
        guesses.refusal = null
        scrollTo(hasText("Retry"))
        compose.onNodeWithText("Retry").performClick()
        scrollTo(hasText("1 photo"))
        scrollTo(hasText("2 photos are still being processed and cannot be found here yet."))
        scrollTo(hasContentDescription("IMG_7.jpg"))

        guesses.refusal = FakeGallery.Answer(400, """{"error":"Say what to look for as well.","field":"q","code":"unclear_search"}""")
        scrollTo(hasContentDescription("Clear search"))
        compose.onNodeWithContentDescription("Clear search").performClick()
        search("!boat", isOpen = true)
        scrollTo(hasText("Say what to look for as well."))
        assertTrue(compose.onAllNodes(hasText("Retry")).fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun guessesComeFromTheChosenAlbum() {
        val gallery = connect(FakeGuesses(order))
        compose.onNodeWithText("Summer in Split").performClick()
        waitFor(hasText("Search this album"))
        compose.onNodeWithText("Search this album").performScrollTo().performClick()
        search("IMG_2", isOpen = true)
        waitFor(hasText(SHOW))
        scrollTo(hasText("Show more"))
        compose.onNodeWithText("Show more").performClick()
        scrollTo(hasText("14 photos"))
        assertEquals(listOf("split", "split"), gallery.requests.filter { it.url.encodedPath == "/api/photo-search" }
            .map { it.url.queryParameter("album") })
    }

    @Test
    fun anotherFilterLeavesOnlyANote() {
        val gallery = connect(FakeGuesses(order))
        search("IMG_2")
        waitFor(hasText(SHOW))
        val asked = gallery.asked()
        compose.onNodeWithText("Filters").performScrollTo().performClick()
        waitFor(hasText("Has a location"))
        compose.onNodeWithText("Has a location").performScrollTo().performClick()
        compose.waitUntilDoesNotExist(hasText(SHOW), TIMEOUT)
        scrollTo(hasText("This works only without filters, or with just the Album filter."))
        assertEquals(asked, gallery.asked())
    }

    @Test
    fun nothingShowsWithoutTheFeatureOrInAlbumsWithoutIt() {
        for (guesses in listOf(null, FakeGuesses(order, isOn = false))) {
            val gallery = connect(guesses, role = "Reader")
            openDetails()
            assertTrue(compose.onAllNodes(hasText("Photo search")).fetchSemanticsNodes().isEmpty())
            goBack()
            search("IMG_2")
            waitFor(hasText("11 photos from 1 album"))
            compose.waitForIdle()
            assertTrue(compose.onAllNodes(hasText(SHOW)).fetchSemanticsNodes().isEmpty())
            assertEquals(0, gallery.asked())
        }
    }

    @Test
    fun anAdminTurnsPhotoSearchOnAndOff() {
        val guesses = FakeGuesses(order, isOn = false).apply { waiting = 10 }
        connect(guesses)
        openDetails()
        compose.onNodeWithText("Turn on photo search").performScrollTo().performClick()
        waitFor(hasText("Turn on photo search for “Summer in Split”?"))
        waitFor(hasText("Who can search"))
        inDialog(hasText("Turn on")).performClick()
        waitFor(hasText("Turn off photo search"))
        waitFor(hasText("20 of 30 photos processed. This continues when you leave the page."))
        guesses.waiting = 0
        waitFor(hasText("All photos are processed (30)."))

        // Search knows about the change at once, without a visit to the list of albums.
        openSearchFromMenu()
        search("IMG_2", isOpen = true)
        waitFor(hasText(SHOW))
        goBack()
        openDetails()

        compose.onNodeWithText("Turn off photo search").performScrollTo().performClick()
        waitFor(hasText("Turn off photo search?"))
        inDialog(hasText("Turn off and delete")).performClick()
        waitFor(hasText("Turn on photo search"))
        openSearchFromMenu()
        search("IMG_2", isOpen = true)
        waitFor(hasText("11 photos from 1 album"))
        compose.waitUntilDoesNotExist(hasText(SHOW), TIMEOUT)
    }

    private fun openSearchFromMenu() {
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("Search").performClick()
    }

    private fun openDetails() {
        waitFor(hasText("Summer in Split"))
        compose.onNodeWithText("Summer in Split").performClick()
        waitFor(hasText("Details"))
        compose.onNodeWithText("Details").performClick()
        waitFor(hasText("Two weeks by the sea.", substring = true))
    }

    /** Types the words and hides the keyboard, which would cover the results. */
    private fun search(words: String, isOpen: Boolean = false) {
        if (!isOpen) {
            waitFor(hasText(FIELD))
            compose.onNodeWithText(FIELD).performScrollTo().performClick()
        }
        waitFor(hasContentDescription(FIELD))
        val field = compose.onNodeWithContentDescription(FIELD)
        field.performTextInput(words)
        field.performImeAction()
    }

    private fun inDialog(matcher: SemanticsMatcher) =
        compose.onNode(matcher and hasAnyAncestor(isDialog()) and SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick))

    private fun scrollTo(matcher: SemanticsMatcher) {
        compose.waitUntil(TIMEOUT) {
            runCatching { compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher) }.isSuccess
        }
    }

    private fun goBack() = activity!!.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitForPhoto(number: Int, total: Int) = waitFor(hasText("Photo $number of $total", substring = true))

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val FIELD = "Search photos and albums"
        const val HEADING = "Photos that may match"
        const val SHOW = "See photos that may match"
        const val TIMEOUT = 10_000L
    }
}
