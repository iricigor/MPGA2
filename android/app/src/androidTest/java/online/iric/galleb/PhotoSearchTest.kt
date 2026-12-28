package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class PhotoSearchTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
    private val signIn = FakeSignIn()
    private val gallery = FakeGallery(photoCount = 30).apply { hasSearch = true }

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(signIn, gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun combinesWordsAndFiltersInTheDemo() {
        waitFor(hasText("Summer in Split"))
        signIn.status.value = AuthStatus.SignedOut
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        compose.onNodeWithText(FIELD).performScrollTo().performClick()
        search("SARAC lake")
        waitFor(hasText("1 photo from 1 album"))
        scrollTo(hasContentDescription("Lake in the fog.jpg"))

        // An album without a date shows that of its cover, as in the list of albums.
        scrollTo(hasContentDescription("Clear search"))
        compose.onNodeWithContentDescription("Clear search").performClick()
        search("SARAC")
        scrollTo(hasText("Autumn in Šarac") and hasText("October 2025", substring = true))

        scrollTo(hasContentDescription("Clear search"))
        compose.onNodeWithContentDescription("Clear search").performClick()
        compose.onNodeWithText("Filters").performScrollTo().performClick()
        waitFor(hasText("Tag"))
        compose.onNodeWithText("Tag").performScrollTo().performClick()
        val lake = hasText("Lake") and hasAnyAncestor(isPopup())
        waitFor(lake)
        compose.onNode(lake).performScrollTo().performClick()
        waitFor(hasText("2 photos from 2 albums"))
        compose.onNodeWithText("My favorites").performScrollTo().performClick()
        waitFor(hasText("1 photo from 1 album"))
        scrollTo(hasContentDescription("Lakeside.jpg"))
        compose.onNodeWithContentDescription("Lakeside.jpg").performClick()
        waitForPhoto(1, 1)
        goBack()
        waitFor(hasText("1 photo from 1 album"))

        scrollTo(hasText("Tag: Lake"))
        compose.onNodeWithText("Has a location").performScrollTo().performClick()
        waitFor(hasText("Searched all your albums for", substring = true))
        compose.onNode(hasText("Tag: Lake")).performScrollTo().performClick()
        compose.waitUntilDoesNotExist(hasText("Tag: Lake"), TIMEOUT)
    }

    @Test
    fun aPersonIsFoundInTheirOwnAlbumOnly() {
        waitFor(hasText("Summer in Split"))
        signIn.status.value = AuthStatus.SignedOut
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        compose.onNodeWithText(FIELD).performScrollTo().performClick()
        waitFor(hasText("Filters"))
        compose.onNodeWithText("Filters").performScrollTo().performClick()
        waitFor(hasText("Person in the photo"))
        choose("Person in the photo", "Nora (Autumn in Šarac)")
        waitFor(hasText("1 photo from 1 album"))
        scrollTo(hasText("Person: Nora (Autumn in Šarac)"))
        choose("Person in the photo", "Nora (Sample weekend)")
        waitFor(hasText("3 photos from 1 album"))

        choose("Album", "Sample weekend")
        waitFor(hasText("Person: Nora"))
        choose("Album", "Autumn in Šarac")
        waitFor(hasText("Album: Autumn in Šarac"))
        compose.waitUntilDoesNotExist(hasText("Person: Nora"), TIMEOUT)
        waitFor(hasText("4 photos from 1 album"))
    }

    @Test
    fun staysWithinTheResultsAndReturnsToThem() {
        waitFor(hasText(FIELD))
        compose.onNodeWithText(FIELD).performScrollTo().performClick()
        search("IMG_2")
        waitFor(hasText(FOUND))
        scrollTo(hasContentDescription("IMG_2.jpg"))
        compose.onNodeWithContentDescription("IMG_2.jpg").performClick()
        waitForPhoto(1, 11)
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitForPhoto(2, 11)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Show in album").performClick()
        waitForPhoto(20, 30)
        goBack()
        compose.waitUntilDoesNotExist(hasText("Photo 20 of 30", substring = true), TIMEOUT)
        goBack()
        waitForPhoto(2, 11)
        goBack()
        waitFor(hasContentDescription("IMG_20.jpg"))
        scrollTo(hasText(FOUND))
    }

    @Test
    fun searchesOneAlbum() {
        waitFor(hasText("Summer in Split"))
        compose.onNodeWithText("Summer in Split").performClick()
        waitFor(hasText("Search this album"))
        compose.onNodeWithText("Search this album").performScrollTo().performClick()
        waitFor(hasText("Album: Summer in Split"))
        search("IMG_30")
        waitFor(hasText("1 photo from 1 album"))
        val asked = gallery.requests.last { it.url.queryParameter("q") != null }.url
        assertEquals("split" to "IMG_30", asked.queryParameter("album") to asked.queryParameter("q"))

        compose.onNodeWithContentDescription("Menu").performClick()
        val item = hasText("Search") and hasAnyAncestor(hasScrollToIndexAction() and hasAnyDescendant(hasText("All albums")))
        waitFor(item)
        compose.onNode(item).performClick()
        waitFor(hasText("Type a word or choose a filter.", substring = true))
    }

    /** Types the words and hides the keyboard, which would cover the results. */
    private fun search(words: String) {
        waitFor(hasContentDescription(FIELD))
        val field = compose.onNodeWithContentDescription(FIELD)
        field.performTextInput(words)
        field.performImeAction()
    }

    private fun choose(filter: String, option: String) {
        scrollTo(hasText(filter))
        compose.onNodeWithText(filter).performScrollTo().performClick()
        val item = hasText(option) and hasAnyAncestor(isPopup())
        waitFor(item)
        compose.onNode(item).performScrollTo().performClick()
    }

    private fun scrollTo(matcher: SemanticsMatcher) = compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher)

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitForPhoto(number: Int, total: Int) = waitFor(hasText("Photo $number of $total", substring = true))

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val FIELD = "Search photos and albums"
        const val FOUND = "11 photos from 1 album"
        const val TIMEOUT = 10_000L
    }
}
