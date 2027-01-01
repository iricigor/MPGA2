package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Adds photos of the phone to an album, with everything of the app in between. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class PhoneUploadsTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
    private val uploads = FakeUploads()
    private val gallery = FakeGallery(uploads = uploads)

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(), gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun newPhotosAppearAndDuplicatesAreReviewedAtTheEnd() {
        openAlbum()
        val loads = countLoads()
        compose.addPhotos(listOf(photo(6), photo(7)))
        waitFor("2 photos uploaded")
        waitFor("7 photos")
        assertEquals(loads + 1, countLoads())

        gallery.removedPhotos += "6"
        // Photo 10 is identical to photo 9.
        compose.addPhotos(listOf(photo(6), photo(7), photo(8), photo(9), photo(10, copy = 9)))
        waitFor("3 of the chosen files for “Summer in Split” are exact copies, so they were set aside.")
        assertEquals(setOf(6, 7, 8, 9), uploads.stored)
        compose.onNodeWithText("Skip duplicates").performClick()
        waitFor("“IMG_6.jpg” restored from the recycle bin.", substring = true)
        compose.onNodeWithText("2 duplicates skipped.", substring = true).assertIsDisplayed()
        waitFor("9 photos")
        assertEquals(setOf(6, 7, 8, 9), uploads.stored)
    }

    @Test
    fun duplicatesWaitUntilSomebodyReviewsThem() {
        openAlbum()
        compose.addPhotos(listOf(photo(6)))
        waitFor("1 photo uploaded")

        uploads.delay = Long.MAX_VALUE
        // Photo 8 is identical to photo 6.
        compose.addPhotos(listOf(photo(7), photo(8, copy = 6)))
        waitFor("Uploading 0 of 1 photo", substring = true)
        goBack()
        waitFor("Albums")
        compose.onNodeWithText("Uploading 0 of 1 photo", substring = true).assertIsDisplayed()
        uploads.delay = 0
        waitFor("Review duplicates")
        compose.onNodeWithText("Upload anyway").assertDoesNotExist()

        compose.onNodeWithText("Review duplicates").performClick()
        waitFor("Upload anyway")
        assertEquals(setOf(6, 7), uploads.stored)
        compose.onNodeWithText("Upload anyway").performClick()
        compose.waitUntil(TIMEOUT) { uploads.stored == setOf(6, 7, 8) }
        waitFor("1 photo uploaded")
        compose.onNodeWithText("Review duplicates").assertDoesNotExist()
    }

    @Test
    fun aRefusedPhotoCanBeSentAgain() {
        openAlbum()
        uploads.refused = setOf("IMG_7.jpg")
        compose.addPhotos(listOf(photo(6), photo(7)))
        waitFor("1 of 2 photos uploaded")
        compose.onNodeWithText("1 failed").assertIsDisplayed()

        compose.onNodeWithText("Show files").performScrollTo().performClick()
        waitFor("Summer in Split: IMG_7.jpg")
        compose.onNodeWithText("The test refuses this photo.").assertIsDisplayed()
        uploads.refused = emptySet()
        compose.onNode(hasText("Retry") and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(TIMEOUT) { uploads.stored == setOf(6, 7) }
        compose.onNodeWithText("Close").performClick()
        waitFor("1 photo uploaded")
        waitFor("7 photos")
    }

    @Test
    fun uploadsGoOnWhenTheAppIsBackOnTheScreen() {
        openAlbum()
        uploads.delay = Long.MAX_VALUE
        compose.addPhotos(listOf(photo(6), photo(7)))
        compose.waitUntil(TIMEOUT) { uploads.countUnderWay() == 2 }

        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        // Android does this to an app that is not on the screen.
        uploads.isOffline = true
        // Long enough for all attempts that a photo has.
        Thread.sleep(3000)
        uploads.isOffline = false
        uploads.delay = 0
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        waitFor("2 photos uploaded")
        assertEquals(setOf(6, 7), uploads.stored)
    }

    @Test
    fun loggingOutStopsAllUploads() {
        openAlbum()
        uploads.delay = Long.MAX_VALUE
        compose.addPhotos((6..20).map(::photo))
        compose.waitUntil(TIMEOUT) { uploads.countUnderWay() > 1 }
        goBack()
        waitFor("Albums")
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("Log out").performClick()
        compose.waitUntil(TIMEOUT) { uploads.countUnderWay() == 0 }

        waitFor("Log in with Google")
        uploads.delay = 0
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Summer in Split")
        compose.onNodeWithText("Show files").assertDoesNotExist()
        assertEquals(emptySet<Int>(), uploads.stored)
    }

    private fun photo(number: Int, copy: Int = number) = testPhoto("IMG_$number.jpg", copy)

    private fun countLoads() =
        gallery.requests.count { it.method == "GET" && it.url.encodedPath == "/api/albums/split/photo-list" }

    private fun openAlbum() {
        waitFor("Summer in Split")
        compose.onNodeWithText("Summer in Split").performClick()
        waitFor(hasContentDescription("IMG_1.jpg"))
    }

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitFor(text: String, substring: Boolean = false) = waitFor(hasText(text, substring))

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
