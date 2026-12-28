package online.iric.galleb

import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.gallery.AlbumInput
import online.iric.galleb.gallery.GalleryLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class LinksTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication
    private val gallery = FakeGallery(photoCount = 40)
    private val authentication = FakeSignIn()

    init {
        app.connect(authentication, gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun opensAnAlbum() {
        waitFor("Albums")
        open(GalleryLink("split"))
        waitFor("People")
        compose.onNodeWithText("Summer in Split").assertIsDisplayed()
        goBack()
        waitFor("Family weekend")
        compose.activityRule.scenario.recreate()
        waitFor("Family weekend")
    }

    @Test
    fun opensAPhotoFromAnotherPage() {
        waitFor("Family weekend")
        compose.onNodeWithText("Family weekend").performClick()
        waitFor("This album is empty.")
        open(GalleryLink("split", "39"))
        waitForPhoto(39)
        compose.activityRule.scenario.recreate()
        waitForPhoto(39)
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitForPhoto(40)
        goBack()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_40.jpg"), TIMEOUT)
        compose.onNodeWithText("Photo not found").assertDoesNotExist()
        goBack()
        waitFor("Family weekend")
    }

    @Test
    fun keepsTheLinkThroughSignIn() {
        authentication.status.value = AuthStatus.SignedOut
        waitFor("Log in with Google")
        open(GalleryLink("split", "2"))
        waitFor("Sign in to open the linked photo. Only members of the album can see it.")

        // Android may close the app while the browser is open. Only what the activity saved is left then.
        val signIn = FakeSignIn(AuthStatus.SignedOut)
        compose.activityRule.scenario.onActivity { it.lifecycle.addObserver(Reconnect { app.connect(signIn, gallery) }) }
        compose.activityRule.scenario.recreate()
        waitFor("Sign in to open the linked photo. Only members of the album can see it.")
        compose.onNodeWithText("Log in with Google").performScrollTo().performClick()
        waitForPhoto(2)
        assertNull(app.services.link.value)
    }

    @Test
    fun waitsForAccessToAnyAlbum() {
        waitFor("Albums")
        gallery.onlyAnswer = FakeGallery.Answer(403, """{"error":"Join an album.","code":"no_membership"}""")
        compose.activityRule.scenario.onActivity { it.viewModelStore.clear() }
        compose.activityRule.scenario.recreate()
        waitFor("Try again")
        open(GalleryLink("split"))
        compose.onNodeWithText("You don't have access").assertIsDisplayed()
        gallery.onlyAnswer = null
        compose.onNodeWithText("Try again").performClick()
        waitFor("People")
        compose.onNodeWithText("Summer in Split").assertIsDisplayed()
    }

    @Test
    fun showsNothingPrivateToANonMember() {
        waitFor("Albums")
        open(GalleryLink("club", "1"))
        waitFor("You are not a member of this album.", substring = true)
        compose.onNodeWithText("Photo not found").assertDoesNotExist()
        compose.onNodeWithText("Copy link").assertDoesNotExist()
    }

    @Test
    fun tellsWhatIsMissing() {
        waitFor("Albums")
        open(GalleryLink("split", "deleted"))
        waitFor("Photo not found")
        compose.onNodeWithText("This photo is not in “Summer in Split”", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Open the album").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)

        open(GalleryLink("deleted"))
        waitFor("Album not found")
        compose.onNodeWithText("Retry").assertDoesNotExist()
        compose.onNodeWithText("All albums", substring = true).performClick()
        waitFor("Family weekend")
    }

    @Test
    fun leadsToAPhotoThatMoved() {
        gallery.movedPhotos = mapOf("7" to GalleryLink("split", "5"), "8" to null)
        waitFor("Albums")
        open(GalleryLink("weekend", "8"))
        waitFor("This photo was moved")
        compose.onNodeWithText("It is no longer in “Family weekend”, but in an album that you are not a member of.").assertIsDisplayed()
        compose.onNodeWithText("Open the photo").assertDoesNotExist()

        open(GalleryLink("weekend", "7"))
        waitFor("It is now in “Summer in Split”.")
        compose.onNodeWithText("Open the photo").performScrollTo().performClick()
        waitForPhoto(5)
    }

    @Test
    fun aPhotoDeletedFromTheViewerIsNoWrongLinkUntilOpenedAgain() {
        waitFor("Albums")
        open(GalleryLink("split", "2"))
        waitForPhoto(2)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Delete photo").performClick()
        waitFor("Delete photo IMG_2.jpg?")
        compose.onNodeWithText("Delete", substring = false).performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
        compose.onNodeWithText("Photo not found").assertDoesNotExist()

        // It is in the recycle bin now, where a link does not lead.
        open(GalleryLink("split", "2"))
        waitFor("Photo not found")
    }

    @Test
    fun keepsDemoAndAccountApart() {
        waitFor("Albums")
        open(GalleryLink("demo-1"))
        waitFor(DEMO, substring = true)
        compose.onNodeWithText("OK", ignoreCase = true).performClick()
        compose.waitUntilDoesNotExist(hasText(DEMO, substring = true), TIMEOUT)
        waitFor("Family weekend")

        authentication.status.value = AuthStatus.SignedOut
        waitFor("Continue as demo admin")
        open(GalleryLink("demo-1"))
        waitFor(DEMO, substring = true)
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor("Sample weekend")
        assertNull(app.services.link.value)
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        val album = runBlocking { demo.createAlbum(AlbumInput("Demo trip", "", "", "")) }
        open(GalleryLink(album.id))
        waitFor("This album is empty.")
        compose.onNodeWithText("Demo trip").assertIsDisplayed()

        open(GalleryLink("split"))
        waitFor("Leave the demo?")
        compose.onNodeWithText("Stay in the demo").performClick()
        compose.waitUntilDoesNotExist(hasText("Leave the demo?"), TIMEOUT)
        compose.onNodeWithText("Demo trip").assertIsDisplayed()
        open(GalleryLink("split"))
        waitFor("Leave the demo?")
        compose.onNodeWithText("Log out").performClick()
        waitFor("Sign in to open the linked album. Only members of the album can see it.")
        compose.onNodeWithText("Log in with Google").performScrollTo().performClick()
        waitFor("Summer in Split")
        waitFor("People")
    }

    @Test
    fun copiesLinks() {
        waitFor("Albums")
        open(GalleryLink("split"))
        waitFor("Share link")
        compose.onNodeWithText("Copy link").performClick()
        assertEquals("https://galleb.iric.online/albums/split", copied())
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
        compose.onNodeWithContentDescription("IMG_1.jpg").performClick()
        waitForPhoto(1)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Copy link").performClick()
        assertEquals("https://galleb.iric.online/albums/split/photos/1", copied())
    }

    /** Like a tap on the link in another app. */
    private fun open(link: GalleryLink) {
        compose.waitForIdle()
        val view = Intent(Intent.ACTION_VIEW, Uri.parse(link.address)).addCategory(Intent.CATEGORY_BROWSABLE)
        val covers = InstrumentationRegistry.getInstrumentation().addMonitor(LinkActivity::class.java.name, null, false)
        app.startActivity(view.setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        checkNotNull(covers.waitForActivityWithTimeout(TIMEOUT))
        // The app has no content for the test while the link's own activity covers it.
        compose.waitUntil(TIMEOUT) { compose.activityRule.scenario.state == Lifecycle.State.RESUMED }
    }

    private fun copied(): String {
        compose.waitForIdle()
        return compose.runOnUiThread {
            app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString()
        }
    }

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun waitFor(text: String, substring: Boolean = false) =
        compose.waitUntilAtLeastOneExists(hasText(text, substring), TIMEOUT)

    private fun waitForPhoto(number: Int) = waitFor("Photo $number of 40", substring = true)

    private companion object {
        const val DEMO = "This link leads to demo content, which is temporary."
        const val TIMEOUT = 10_000L
    }
}

/** Loses what the app kept in memory once the activity is gone. */
private class Reconnect(private val connect: () -> Unit) : DefaultLifecycleObserver {
    override fun onDestroy(owner: LifecycleOwner) = connect()
}
