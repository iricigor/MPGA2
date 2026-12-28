package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The map, the calendar and "On this day", in the demo. A fake map service answers. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class OverviewTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery(), onThisDay = true)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun listsPlacesAndLoadsTheMapOnRequest() {
        openDemo()
        chooseInMenu("Map")
        waitFor(hasText("9 photos with a location in 7 places"))
        scrollTo(hasText("45.65° N, 13.77° E")).performClick()
        waitFor(hasText("Near 45.65° N, 13.77° E"))
        waitFor(hasContentDescription("Harbor lights.jpg"))
        goBack()
        waitFor(hasText("45.65° N, 13.77° E"))
        scrollTo(hasText("Show them")).performClick()
        waitFor(hasText("Photos without a location"))
        goBack()
        waitFor(hasText("Show them"))
        assertEquals(emptyList<String>(), app.mapRequests)

        scrollTo(hasText("Show the map")).performClick()
        waitFor(hasText("© OpenStreetMap contributors"))
        compose.waitUntil(TIMEOUT) { app.mapRequests.isNotEmpty() }
        assertTrue("${app.mapRequests}", app.mapRequests.all { it.startsWith("https://tile.openstreetmap.org/") })
        val marker = hasContentDescription(" near ", substring = true)
        waitFor(marker)
        compose.onAllNodes(marker).onFirst().performScrollTo().performClick()
        waitFor(hasText("Near ", substring = true))
        goBack()
        waitFor(hasText("Stop using the map"))
        scrollTo(hasText("Stop using the map")).performClick()
        waitFor(hasText("Show the map"))
    }

    @Test
    fun opensADayFromTheStartPageAndTheCalendar() {
        openDemo()
        // The latest one, which is 3 years ago except on 29 February.
        compose.onAllNodes(hasText(" years ago", substring = true)).onFirst().performScrollTo().performClick()
        waitFor(hasContentDescription("River bend.jpg"))
        compose.onNodeWithContentDescription("Bridge at noon.jpg").assertExists()
        goBack()
        val day = hasContentDescription(", 2 photos", substring = true)
        waitFor(day)
        scrollTo(day).performClick()
        waitFor(hasContentDescription("River bend.jpg"))
        goBack()
        val earlier = hasContentDescription("Earlier: ", substring = true)
        waitFor(earlier)
        scrollTo(earlier).performClick()
        compose.waitUntilDoesNotExist(day, TIMEOUT)
    }

    @Test
    fun hidesThisDayUntilTheProfileBringsItBack() {
        openDemo()
        compose.onNodeWithText("Hide").performScrollTo().performClick()
        compose.waitUntilDoesNotExist(hasText("On this day"), TIMEOUT)
        chooseInMenu("Your profile")
        val setting = "Show photos from the same day in earlier years on the start page"
        waitFor(hasText(setting))
        compose.onNodeWithText(setting).performScrollTo().performClick()
        goBack()
        // The profile has the same heading, but not this button.
        waitFor(hasText("Hide"))
        compose.onNodeWithText("Hide").performScrollTo().assertIsDisplayed()
    }

    private fun openDemo() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("On this day"))
    }

    private fun chooseInMenu(text: String) {
        compose.onNodeWithContentDescription("Menu").performClick()
        val menu = hasScrollToIndexAction() and hasAnyDescendant(hasText("All albums"))
        compose.waitUntilExactlyOneExists(menu, TIMEOUT)
        compose.onNode(menu).performScrollToNode(hasText(text))
        compose.onNode(hasText(text) and hasAnyAncestor(menu)).performClick()
    }

    private fun scrollTo(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher)
        return compose.onNode(matcher).performScrollTo()
    }

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
