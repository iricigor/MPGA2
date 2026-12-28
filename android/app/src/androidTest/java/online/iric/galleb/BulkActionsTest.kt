package online.iric.galleb

import android.content.Context
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream
import kotlinx.coroutines.runBlocking
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.ZipTarget
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** In the demo, which has two albums, so that photos can move. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class BulkActionsTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery())
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    private val demo: GallerySource get() = checkNotNull(app.services.signIn.state.value.demo)

    @Test
    fun choosesPhotosByDragging() {
        openAlbum()
        scrollTo("Morning hills.jpg")
        scrollTo("Pine ridge.jpg")
        val from = compose.onNodeWithContentDescription("Morning hills.jpg").assertIsDisplayed().fetchSemanticsNode().boundsInRoot.center
        val to = compose.onNodeWithContentDescription("Pine ridge.jpg").assertIsDisplayed().fetchSemanticsNode().boundsInRoot.center
        compose.onRoot().performTouchInput {
            down(from)
            advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100)
            repeat(10) { moveTo(from + (to - from) * ((it + 1) / 10f)) }
            up()
        }
        waitFor(hasText("2 selected"))
        compose.onNodeWithContentDescription("Morning hills.jpg").assertIsSelected()
        compose.onNodeWithContentDescription("Pine ridge.jpg").assertIsSelected()
    }

    @Test
    fun movesPhotosToAnotherAlbum() {
        openAlbum()
        val autumn = names("Autumn in Šarac").toSet()
        choose("Way home.jpg", "Lakeside.jpg")
        compose.onNodeWithContentDescription("Move").performClick()
        waitFor(hasText("Reactions, comments, favorites and the names of people in the photos do not, and are removed.", substring = true))
        compose.onNodeWithText("Choose an album").performScrollTo().performClick()
        val target = hasText("Autumn in Šarac") and hasAnyAncestor(isPopup())
        waitFor(target)
        compose.onNode(target).performClick()
        waitFor(hasText("Everyone in “Autumn in Šarac” will see the photos", substring = true))
        waitFor(hasText("Move 2 photos"))
        compose.onNodeWithText("Move 2 photos").performClick()
        compose.waitUntilDoesNotExist(hasContentDescription("Lakeside.jpg"), TIMEOUT)
        compose.waitUntilDoesNotExist(hasText("Move photos"), TIMEOUT)
        assertEquals(4, names("Sample weekend").size)
        assertEquals(setOf("Way home.jpg", "Lakeside.jpg"), names("Autumn in Šarac").toSet() - autumn)
    }

    @Test
    fun deletesPhotosAfterOneQuestion() {
        openAlbum()
        choose("Way home.jpg", "Evening walk.jpg")
        compose.onNodeWithContentDescription("Delete").performClick()
        waitFor(hasText("Delete 2 photos?"))
        waitFor(hasText("can be restored for 30 days.", substring = true))
        compose.onNodeWithText("Delete 2 photos").performClick()
        compose.waitUntilDoesNotExist(hasContentDescription("Evening walk.jpg"), TIMEOUT)
        assertEquals(4, names("Sample weekend").size)
        val binned = runBlocking { demo.recycleBin(albumId("Sample weekend")) }
        assertEquals(setOf("Way home.jpg", "Evening walk.jpg"), binned.map { it.photo.name }.toSet())
    }

    @Test
    fun addsAndRemovesTags() {
        openAlbum()
        choose("Morning hills.jpg", "Pine ridge.jpg")
        compose.onNodeWithContentDescription("More actions").performClick()
        compose.onNodeWithText("Edit tags").performClick()
        waitFor(hasText("Edit tags of 2 photos"))
        compose.onNodeWithContentDescription("Remove Hills from 2 photos").performScrollTo().performClick()
        compose.onNodeWithText("Add tags").performScrollTo().performTextInput("trip")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntilDoesNotExist(hasText("Edit tags of 2 photos"), TIMEOUT)
        compose.waitUntil(TIMEOUT) { tags("Morning hills.jpg") == listOf("Sunrise", "trip") }
        compose.waitUntil(TIMEOUT) { tags("Pine ridge.jpg") == listOf("Pines", "trip") }
    }

    /** The system asks for the place of the file, which is not part of the app. So this starts behind that question. */
    @Test
    fun tellsHowADownloadEnded() {
        openAlbum()
        waitFor(hasText("Download album"))
        val file = MemoryFile()
        val photos = runBlocking { demo.photos(albumId("Sample weekend")) }
        val album = runBlocking { demo.album(albumId("Sample weekend")) }
        val source = demo
        compose.runOnUiThread { assertTrue(app.services.downloads.start(source, album, photos, file)) }
        waitFor(hasText("Download complete"))
        compose.onNodeWithText("6 photos saved in “Sample weekend.zip”.").assertIsDisplayed()
        compose.onNodeWithText("Close").performClick()
        compose.waitUntilDoesNotExist(hasText("Download complete"), TIMEOUT)
        val packed = ZipInputStream(ByteArrayInputStream(file.content.toByteArray())).use { zip ->
            generateSequence { zip.nextEntry?.name }.toSet()
        }
        assertEquals(photos.map { it.name }.toSet(), packed)
    }

    private class MemoryFile : ZipTarget {
        val content = ByteArrayOutputStream()

        override fun name() = "Sample weekend.zip"
        override fun open() = content
        override fun keep() = Unit
        override fun delete() = Unit
    }

    private fun albumId(title: String) = runBlocking { demo.albumListing().items.single { it.title == title }.id }

    private fun names(album: String) = runBlocking { demo.photos(albumId(album)).map { it.name } }

    private fun tags(name: String) =
        runBlocking { demo.photos(albumId("Sample weekend")).single { it.name == name }.description?.tags }

    private fun openAlbum() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        compose.onNodeWithText("Sample weekend").performClick()
        waitFor(hasText("Slideshow"))
    }

    private fun choose(first: String, second: String) {
        scrollTo(first)
        compose.onNodeWithContentDescription(first).performTouchInput { longClick() }
        waitFor(hasText("1 selected"))
        scrollTo(second)
        compose.onNodeWithContentDescription(second).performClick()
        waitFor(hasText("2 selected"))
    }

    private fun scrollTo(name: String) {
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasContentDescription(name))
    }

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}
