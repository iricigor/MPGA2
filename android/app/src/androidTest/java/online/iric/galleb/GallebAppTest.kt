package online.iric.galleb

import android.content.Intent
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.runBlocking
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.Account
import online.iric.galleb.gallery.UploadFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class GallebAppTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as TestApplication
    private val gallery = FakeGallery(photoCount = 40)
    private val authentication = FakeSignIn()

    init {
        // The rule opens the app before the test begins.
        app.connect(authentication, gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun signsInAndOut() {
        waitFor("Albums")
        compose.onNodeWithText("Log out").performClick()
        waitFor("Log in with Google")
        compose.onNodeWithText("Log in with Microsoft").performClick()
        waitFor("Albums")
        compose.onNodeWithText("Ada Lovelace · Profile").performClick()
        waitFor("Your profile")
        compose.onNodeWithText("ada@example.com").assertIsDisplayed()
        compose.onNodeWithText("Microsoft").assertIsDisplayed()
        compose.onNodeWithText("Summer in Split: Admin").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun togglesAppearanceFromSignInAndGallery() {
        waitFor("Albums")
        compose.onNodeWithText("Log out").performClick()
        waitFor("Appearance")
        compose.onNodeWithText("Light").performClick()
        compose.onNodeWithContentDescription("Switch to dark theme").assertIsDisplayed().performClick()
        compose.onNodeWithText("Dark").assertIsSelected()
        assertTrue(compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance() < 0.1f)
        compose.onNodeWithContentDescription("Switch to light theme").assertIsDisplayed()
        compose.activityRule.scenario.recreate()
        waitFor("Appearance")
        compose.onNodeWithContentDescription("Switch to light theme").assertIsDisplayed()
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Albums")
        compose.onNodeWithContentDescription("Switch to light theme").assertIsDisplayed().performClick()
        compose.onNodeWithContentDescription("Switch to dark theme").assertIsDisplayed()
        assertTrue(compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance() > 0.8f)
        compose.activityRule.scenario.recreate()
        waitFor("Albums")
        compose.onNodeWithContentDescription("Switch to dark theme").assertIsDisplayed()
        compose.onNodeWithText("Ada Lovelace · Profile").performClick()
        waitFor("Your profile")
        compose.onNodeWithText("Light").assertIsSelected()
        compose.onNodeWithText("Log out").performClick()
        waitFor("Appearance")
        compose.onNodeWithContentDescription("Switch to dark theme").assertIsDisplayed()
        compose.onNodeWithText("Light").assertIsSelected()
        compose.onNodeWithText("System").performClick()
    }

    @Test
    fun restoresAppearanceBeforeAndAfterSignIn() {
        waitFor("Albums")
        compose.onNodeWithText("Log out").performClick()
        waitFor("Appearance")
        compose.onNodeWithText("Dark").performClick()
        compose.activityRule.scenario.recreate()
        waitFor("Appearance")
        compose.onNodeWithText("Dark").assertIsSelected()
        assertTrue(compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance() < 0.1f)
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Albums")
        compose.onNodeWithText("Ada Lovelace · Profile").performClick()
        waitFor("Your profile")
        compose.onNodeWithText("Dark").assertIsSelected()
        compose.onNodeWithText("Light").performClick()
        compose.activityRule.scenario.recreate()
        waitFor("Your profile")
        compose.onNodeWithText("Light").assertIsSelected()
        assertTrue(compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance() > 0.8f)
        compose.onNodeWithText("System").performClick()
    }

    @Test
    fun onlySystemAppearanceFollowsLiveDeviceChanges() {
        fun shell(command: String): String =
            instrumentation.uiAutomation.executeShellCommand(command).use {
                ParcelFileDescriptor.AutoCloseInputStream(it).readBytes().decodeToString()
            }
        assumeFalse("This system image locks night mode.", shell("dumpsys uimode").contains("mNightModeLocked=true"))
        waitFor("Albums")
        compose.onNodeWithText("Log out").performClick()
        waitFor("Appearance")
        compose.onNodeWithText("System").performClick()
        fun night(value: String) {
            shell("cmd uimode night $value")
        }
        fun waitForBrightness(dark: Boolean) {
            compose.waitUntil(TIMEOUT) {
                val brightness = compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance()
                if (dark) brightness < 0.1f else brightness > 0.8f
            }
        }
        try {
            night("yes")
            waitForBrightness(dark = true)
            night("no")
            waitForBrightness(dark = false)
            compose.onNodeWithText("Light").performClick()
            night("yes")
            waitFor("Appearance")
            waitForBrightness(dark = false)
            compose.onNodeWithText("Dark").performClick()
            night("no")
            waitFor("Appearance")
            waitForBrightness(dark = true)
        } finally {
            night("no")
            compose.onNodeWithText("System").performClick()
        }
    }

    @Test
    fun storageRequiresCapabilityAndClearsOnDenialAndSignOut() {
        waitFor("Albums")
        compose.onNodeWithText("Storage").assertDoesNotExist()
        gallery.canViewStorage = true
        compose.onNodeWithText("Ada Lovelace · Profile").performClick()
        waitFor("Storage")
        compose.onNodeWithText("Storage").performClick()
        waitFor("No photo files are stored.")
        compose.onAllNodesWithText("Total: 0 B")[0].assertIsDisplayed()
        gallery.storageAnswer = FakeGallery.Answer(503, """{"error":"Measurement failed."}""")
        compose.onNodeWithText("Refresh measurement").performClick()
        waitFor("Measurement failed.")
        compose.onNodeWithText("Total: 0 B").assertDoesNotExist()
        gallery.storageAnswer = FakeGallery.Answer(200, """{"measuredAt":"2026-12-27T12:00:00Z",
            "albums":[{"id":"a","title":"Alps storage","original":1024,"preview":512,"thumbnail":128,"total":1664}],
            "blobs":{"original":1024,"preview":512,"thumbnail":128,"total":1664},
            "unassigned":{"original":0,"preview":0,"thumbnail":0,"total":0},"tableEstimate":1024}""")
        compose.onNodeWithText("Retry").performClick()
        waitFor("Originals: 1 KiB")
        compose.onAllNodesWithText("Previews: 512 B")[0].assertIsDisplayed()
        compose.onAllNodesWithText("Thumbnails: 128 B")[0].assertIsDisplayed()
        gallery.storageAnswer = FakeGallery.Answer(403, """{"error":"Storage denied."}""")
        compose.onNodeWithText("Refresh measurement").performClick()
        waitFor("Storage denied.")
        compose.onNodeWithText("Total: 0 B").assertDoesNotExist()
        gallery.canViewStorage = false
        compose.onNodeWithText("Log out").performClick()
        waitFor("Log in with Google")
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Albums")
        compose.onNodeWithText("Storage").assertDoesNotExist()
    }

    @Test
    fun storageDoesNotSurviveAnAccountChange() {
        waitFor("Albums")
        gallery.canViewStorage = true
        compose.onNodeWithText("Ada Lovelace · Profile").performClick()
        waitFor("Storage")
        compose.onNodeWithText("Storage").performClick()
        waitFor("No photo files are stored.")
        gallery.canViewStorage = false
        authentication.status.value = AuthStatus.SignedIn(Account("different", "Other account", "", null, emptyList()))
        waitFor("Albums")
        compose.onNodeWithText("Storage").assertDoesNotExist()
        compose.onNodeWithText("No photo files are stored.").assertDoesNotExist()
    }

    @Test
    fun showsAnAlbumAndItsPhotos() {
        openPhoto()
        compose.onNodeWithText("Album cover").assertIsDisplayed()
        compose.onNodeWithText("Properties").performClick()
        waitFor("43.508133, 16.440193")
        compose.onNodeWithText("2.4 MB").assertIsDisplayed()

        // The first photo is followed by the last one when going backwards.
        compose.onNodeWithContentDescription("Previous photo").performClick()
        waitFor("IMG_40.jpg (40 of 40)")
        compose.activityRule.scenario.recreate()
        waitFor("IMG_40.jpg (40 of 40)")

        compose.onNodeWithText("Close").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_40.jpg"))
        compose.onNodeWithContentDescription("IMG_40.jpg").assertIsDisplayed()
    }

    @Test
    fun zoomsAPhotoAndSwipesToTheNext() {
        openPhoto()
        val photo = compose.onNodeWithContentDescription("IMG_1.jpg")
        photo.performTouchInput {
            pinch(center - Offset(50f, 0f), center - Offset(150f, 0f), center + Offset(50f, 0f), center + Offset(150f, 0f))
        }
        val enlarged = photo.leftEdge()
        assertTrue("$enlarged", enlarged < (-100).dp)
        photo.performTouchInput { swipeLeft() }
        assertTrue("${photo.leftEdge()}", photo.leftEdge() < enlarged)
        compose.onNodeWithText("IMG_1.jpg (1 of 40)").assertIsDisplayed()

        photo.performTouchInput { doubleClick() }
        assertEquals(0.dp, photo.leftEdge())
        photo.performTouchInput { swipeLeft() }
        waitFor("IMG_2.jpg (2 of 40)")
    }

    @Test
    fun aSecondFingerEndsASwipe() {
        openPhoto()
        val photo = compose.onNodeWithContentDescription("IMG_1.jpg")
        photo.performTouchInput {
            down(0, center)
            repeat(10) { moveBy(0, Offset(-width * 0.03f, 0f)) }
        }
        assertTrue("${photo.leftEdge()}", photo.leftEdge() < (-50).dp)
        compose.onNode(isRoot()).performTouchInput { down(1, center + Offset(0f, 200f)) }
        assertEquals(0.dp, photo.leftEdge())
    }

    @Test
    fun returnsToTheSamePlaceAfterAndroidClosedTheApp() {
        openAlbum()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(20)
        compose.onNode(isRoot()).performTouchInput { swipeUp(durationMillis = 1000) }
        val photo = compose.onNodeWithContentDescription("IMG_35.jpg")
        val position = photo.assertIsDisplayed().getUnclippedBoundsInRoot()

        // Only what the app saved is left, and the session has to be loaded again.
        val signIn = FakeSignIn(AuthStatus.Loading)
        app.connect(signIn, gallery)
        compose.activityRule.scenario.onActivity { it.lifecycle.addObserver(ForgetViewModels(it)) }
        compose.activityRule.scenario.recreate()
        compose.onNodeWithText("Summer in Split").assertDoesNotExist()
        signIn.status.value = FakeSignIn.ADA
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_35.jpg"), TIMEOUT)
        assertEquals(position, photo.getUnclippedBoundsInRoot())
    }

    @Test
    fun doesNotOpenASecondCopyOfItself() {
        val starts = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
        compose.activity.startActivity(Intent.makeMainActivity(compose.activity.componentName))
        assertTrue(starts.waitForActivityWithTimeout(TIMEOUT).isFinishing)
        waitFor("Summer in Split")
    }

    @Test
    fun getsANewLinkWhenTheStorageRefusesOne() {
        gallery.refusesFirstLinks = true
        openPhoto()
        compose.waitUntil(TIMEOUT) { gallery.downloads.any { it.encodedPath == "/1/preview" && it.queryParameter("link") == "2" } }
        compose.waitForIdle()
        compose.onNodeWithText("Photo could not be displayed.", substring = true).assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_1.jpg").assertIsDisplayed()
    }

    @Test
    fun keepsTheAlbumsWhileOffline() {
        waitFor("Summer in Split")
        gallery.isOffline = true
        compose.onNode(isRoot()).performTouchInput { swipeDown() }
        waitFor("You appear to be offline. Check your connection and try again.")
        compose.onNodeWithText("Summer in Split").assertExists()

        gallery.isOffline = false
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntilDoesNotExist(hasText("Retry"), TIMEOUT)
        compose.onNodeWithText("Summer in Split").assertIsDisplayed()
    }

    @Test
    fun hidesTheAlbumsFromAnExpiredSession() {
        waitFor("Summer in Split")
        gallery.onlyAnswer = FakeGallery.Answer(401, """{"error":"Your session is invalid or expired. Sign in again."}""")
        compose.onNode(isRoot()).performTouchInput { swipeDown() }
        waitFor("Your session is invalid or expired. Sign in again.")
        compose.onNodeWithText("Summer in Split").assertDoesNotExist()
        compose.onNodeWithText("Sign in again").performClick()
        waitFor("Log in with Google")
    }

    @Test
    fun tellsAUserWithoutAlbumsHowToGetAccess() {
        waitFor("Summer in Split")
        gallery.onlyAnswer = FakeGallery.Answer(403, """{"error":"Join an album.","code":"no_membership"}""")
        compose.onNode(isRoot()).performTouchInput { swipeDown() }
        waitFor("You're signed in as ada@example.com, but you aren't a member of any album.")

        gallery.onlyAnswer = null
        compose.onNodeWithText("Try again").performClick()
        waitFor("Summer in Split")
    }

    @Test
    fun usesTheDemoWithoutClerkOrTheApi() {
        waitFor("Summer in Split")
        authentication.status.value = AuthStatus.Unavailable
        waitFor("Continue as demo admin")
        gallery.isOffline = true
        gallery.requests.clear()
        gallery.downloads.clear()
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor("No albums yet.")
        compose.onNodeWithText("Demo session", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Create album").performClick()
        compose.onAllNodes(hasSetTextAction())[0].performTextReplacement("Demo album")
        compose.onNodeWithText("Save").performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("All albums", substring = true).performClick()
        waitFor("0 photos")

        // The system's photo picker is not part of the app, so this adds the photo behind it.
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        val bitmap = Bitmap.createBitmap(60, 40, Bitmap.Config.ARGB_8888)
        val bytes = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        runBlocking {
            val album = demo.albumListing().items.single().id
            demo.addPhoto(album, "batch", 0, UploadFile("demo.png", bytes)) {}
        }
        compose.onNodeWithText("Demo album").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("demo.png"), TIMEOUT)
        compose.onNodeWithText("Add photos").assertExists()
        compose.activityRule.scenario.recreate()
        compose.waitUntilExactlyOneExists(hasContentDescription("demo.png"), TIMEOUT)
        compose.onNodeWithContentDescription("demo.png").performClick()
        waitFor("demo.png (1 of 1)")
        compose.onNodeWithText("Delete photo").performClick()
        waitFor("This cannot be undone.")
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("Demo Admin · Profile").performClick()
        waitFor("demo.admin@example.com")
        compose.onNodeWithText("Browser-local demo (no account)").assertExists()

        compose.onNodeWithText("Log out").performClick()
        waitFor("Continue as demo admin")
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor("No albums yet.")
        assertEquals(emptyList<Any>(), gallery.requests + gallery.downloads)
    }

    @Test
    fun offersTheDemoWhileClerkKeepsLoading() {
        waitFor("Summer in Split")
        authentication.status.value = AuthStatus.Loading
        waitFor("Continue as demo admin")
        compose.onNodeWithText("Continue as demo admin").performClick()
        waitFor("No albums yet.")
        authentication.status.value = AuthStatus.SignedOut
        compose.waitForIdle()
        compose.onNodeWithText("No albums yet.").assertIsDisplayed()
    }

    @Test
    fun opensTheDemoInsteadOfAnAccountWithoutAccess() {
        waitFor("Summer in Split")
        gallery.onlyAnswer = FakeGallery.Answer(403, """{"error":"Join an album.","code":"no_membership"}""")
        compose.onNode(isRoot()).performTouchInput { swipeDown() }
        waitFor("Sign out and try the demo")
        compose.onNodeWithText("Sign out and try the demo").performClick()
        waitFor("No albums yet.")
        assertEquals(AuthStatus.SignedOut, authentication.status.value)
    }

    @Test
    fun editsAlbumAndUsesTheRecordEtag() {
        openAlbum()
        compose.onNodeWithText("Edit album").performClick()
        compose.onAllNodes(hasSetTextAction())[0].performTextReplacement("Updated album")
        compose.onNodeWithText("Save").performClick()
        waitFor("Updated album")
        assertEquals("album1", gallery.requests.first { it.method == "PATCH" }.header("If-Match"))
    }

    @Test
    fun selectsCoverAndDeletesPhotoAfterConfirmation() {
        openPhoto()
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitFor("IMG_2.jpg (2 of 40)")
        compose.onNodeWithText("Set as cover").performClick()
        compose.waitUntil(TIMEOUT) { gallery.requests.any { it.method == "PUT" } }
        waitFor("Album cover")
        compose.onNodeWithText("Delete photo").performClick()
        waitFor("Delete photo IMG_2.jpg?")
        assertTrue(gallery.requests.none { it.method == "DELETE" })
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("Summer in Split")
        compose.onNodeWithContentDescription("IMG_2.jpg").assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_1.jpg").assertExists()
    }

    @Test
    fun membersCanBeReadButSelfRoleCannotBeChanged() {
        openAlbum()
        compose.onNodeWithText("Members").performClick()
        waitFor("other@example.com")
        compose.onNodeWithText("Contributor", substring = false).performClick()
        compose.waitUntil(TIMEOUT) { gallery.requests.any { it.method == "PATCH" } }
        val request = gallery.requests.first { it.method == "PATCH" }
        assertEquals("/api/albums/split/users/other", request.url.encodedPath)
        assertEquals("u2", request.header("If-Match"))
    }

    @Test
    fun readerCannotEditUploadOrDelete() {
        waitFor("Family weekend")
        compose.onNodeWithText("Family weekend").performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("Edit album").assertDoesNotExist()
        compose.onNodeWithText("Upload photos").assertDoesNotExist()
        compose.onNodeWithText("Delete album").assertDoesNotExist()
        compose.onNodeWithText("Members").assertExists()
    }

    private fun openAlbum() {
        waitFor("Summer in Split")
        compose.onNodeWithText("Summer in Split").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
    }

    private fun openPhoto() {
        openAlbum()
        compose.onNodeWithContentDescription("IMG_1.jpg").performClick()
        waitFor("IMG_1.jpg (1 of 40)")
    }

    /** Where the photo begins, which is outside of the screen while it is enlarged. */
    private fun SemanticsNodeInteraction.leftEdge() = getUnclippedBoundsInRoot().left

    private fun waitFor(text: String) = compose.waitUntilAtLeastOneExists(hasText(text), TIMEOUT)

    private companion object {
        const val TIMEOUT = 10_000L
    }
}

/** View models survive when an activity is recreated, but not when Android removes the app from memory. */
private class ForgetViewModels(private val activity: MainActivity) : DefaultLifecycleObserver {
    override fun onDestroy(owner: LifecycleOwner) = activity.viewModelStore.clear()
}
