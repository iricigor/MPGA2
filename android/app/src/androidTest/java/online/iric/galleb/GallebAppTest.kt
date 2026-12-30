package online.iric.galleb

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performMouseInput
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okio.Buffer
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.gallery.UploadFile
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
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
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        // The rule opens the app before the test begins.
        app.connect(authentication, gallery)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun signsInAndOut() {
        waitFor("Albums")
        chooseInMenu("Log out")
        waitFor("Log in with Google")
        compose.onNodeWithText("Log in with Microsoft").performClick()
        waitFor("Albums")
        compose.onNodeWithContentDescription(PROFILE).performClick()
        waitFor("Your profile")
        compose.onNodeWithText("ada@example.com").assertIsDisplayed()
        compose.onNodeWithText("Microsoft").assertIsDisplayed()
        compose.onNodeWithText("Summer in Split: Admin").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun greetsByFirstNameWithoutAChoiceInSettings() {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().putString("greeting", "Off").commit()
        compose.activityRule.scenario.recreate()
        val greeting = hasText("Hello Ada!") or hasText("Welcome back Ada!") or hasText("Good morning Ada!")
        compose.waitUntilExactlyOneExists(greeting, TIMEOUT)
        chooseInMenu("Settings")
        waitFor("Date format")
        compose.onNodeWithText("Greeting").assertDoesNotExist()
    }

    @Test
    fun togglesAppearanceFromSignInAndGallery() {
        saveAppearance("Light")
        waitFor("Albums")
        chooseInMenu("Log out")
        waitFor("Log in with Google")
        compose.onNodeWithContentDescription("Switch to dark theme").performScrollTo().assertIsDisplayed().performClick()
        assertAppearance(dark = true)
        compose.activityRule.scenario.recreate()
        waitFor("Log in with Google")
        assertAppearance(dark = true)
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Albums")
        compose.onNodeWithContentDescription("Switch to light theme").assertIsDisplayed().performClick()
        assertAppearance(dark = false)
        compose.activityRule.scenario.recreate()
        waitFor("Albums")
        assertAppearance(dark = false)
        chooseInMenu("Log out")
        waitFor("Log in with Google")
        assertAppearance(dark = false)
    }

    @Test
    fun deviceThemeSetsTheInitialAppearanceOnly() {
        fun shell(command: String): String =
            instrumentation.uiAutomation.executeShellCommand(command).use {
                ParcelFileDescriptor.AutoCloseInputStream(it).readBytes().decodeToString()
            }
        assumeTrue("This system image locks night mode.", shell("cmd uimode night yes").contains("Night mode: yes"))
        fun night(isOn: Boolean) {
            shell("cmd uimode night ${if (isOn) "yes" else "no"}")
            val expected = if (isOn) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            compose.waitUntil(TIMEOUT) {
                compose.activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == expected
            }
            waitFor("Albums")
        }
        waitFor("Albums")
        try {
            // Earlier versions of the app saved "System".
            listOf(null, "System").forEach { saved ->
                listOf(true, false).forEach { dark ->
                    night(dark)
                    saveAppearance(saved)
                    assertAppearance(dark)
                    night(!dark)
                    assertAppearance(dark)
                }
            }
            night(true)
            saveAppearance("Light")
            assertAppearance(dark = false)
            night(false)
            saveAppearance("Dark")
            assertAppearance(dark = true)
        } finally {
            night(false)
        }
    }

    /** Restarts the activity with what an earlier start of the app has saved. */
    private fun saveAppearance(value: String?) {
        app.getSharedPreferences("appearance", Context.MODE_PRIVATE).edit().putString("mode", value).commit()
        compose.activityRule.scenario.recreate()
        waitFor("Albums")
    }

    private fun assertAppearance(dark: Boolean) {
        val label = if (dark) "Switch to light theme" else "Switch to dark theme"
        compose.onNodeWithContentDescription(label).assertExists()
        val brightness = compose.onRoot().captureToImage().toPixelMap()[0, 0].luminance()
        assertTrue("$brightness", if (dark) brightness < 0.1f else brightness > 0.8f)
    }

    @Test
    fun storageRequiresCapabilityAndClearsOnDenialAndSignOut() {
        waitFor("Albums")
        openMenu()
        compose.onNodeWithText("Storage").assertDoesNotExist()
        goBack()
        compose.waitUntilDoesNotExist(hasText("Your profile"), TIMEOUT)
        gallery.canViewStorage = true
        compose.onNodeWithContentDescription(PROFILE).performClick()
        chooseInMenu("Storage")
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
        chooseInMenu("Log out")
        waitFor("Log in with Google")
        compose.onNodeWithText("Log in with Google").performClick()
        waitFor("Albums")
        openMenu()
        compose.onNodeWithText("Storage").assertDoesNotExist()
    }

    @Test
    fun searchesAndSortsStorageAlbums() {
        waitFor("Albums")
        gallery.canViewStorage = true
        gallery.storageAnswer = FakeGallery.Answer(200, """{"measuredAt":"2026-12-27T12:00:00Z","albums":[
            {"id":"a","title":"Alps storage","original":1024,"preview":0,"thumbnail":0,"total":1024},
            {"id":"b","title":"Beach storage","original":0,"preview":2048,"thumbnail":0,"total":2048}],
            "blobs":{"original":1024,"preview":2048,"thumbnail":4096,"total":7168},
            "unassigned":{"original":0,"preview":0,"thumbnail":4096,"total":4096},"tableEstimate":1024}""")
        compose.onNodeWithContentDescription(PROFILE).performClick()
        chooseInMenu("Storage")
        waitFor("Total: 7 KiB")
        val list = compose.onNode(hasScrollToNodeAction())
        fun top(text: String): Float {
            list.performScrollToNode(hasText("Files outside current albums"))
            return compose.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y
        }
        assertTrue(top("Beach storage") < top("Alps storage"))

        list.performScrollToIndex(0)
        compose.onNodeWithText("Sort by").performScrollTo().performClick()
        waitFor("Largest originals")
        compose.onNodeWithText("Largest originals").performClick()
        compose.waitUntilDoesNotExist(hasText("Smallest first"))
        assertTrue(top("Alps storage") < top("Beach storage"))

        list.performScrollToIndex(0)
        compose.onNodeWithText("Find an album").performScrollTo().performTextInput(" BEACH ")
        list.performScrollToNode(hasText("Files outside current albums"))
        compose.onNodeWithText("Alps storage").assertDoesNotExist()
        compose.onNodeWithText("Beach storage").assertExists()
        compose.activityRule.scenario.recreate()
        waitFor("Total: 7 KiB")
        compose.onNodeWithText("Largest originals").assertExists()
        compose.onNodeWithText("Alps storage").assertDoesNotExist()

        compose.onNodeWithText("Find an album").performScrollTo().performTextReplacement("city")
        waitFor("No albums match your search.")
        compose.onNodeWithText("Total: 7 KiB").assertExists()
        list.performScrollToNode(hasText("Files outside current albums"))
    }

    @Test
    fun storageDoesNotSurviveAnAccountChange() {
        waitFor("Albums")
        gallery.canViewStorage = true
        compose.onNodeWithContentDescription(PROFILE).performClick()
        chooseInMenu("Storage")
        waitFor("No photo files are stored.")
        gallery.canViewStorage = false
        authentication.status.value = AuthStatus.SignedIn(Account("different", "Other account", "", null, emptyList()))
        waitFor("Albums")
        openMenu()
        compose.onNodeWithText("Storage").assertDoesNotExist()
        compose.onNodeWithText("No photo files are stored.").assertDoesNotExist()
    }

    @Test
    fun showsAnAlbumAndItsPhotos() {
        openPhoto()
        compose.onNodeWithText("Album cover", substring = true).assertIsDisplayed()
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor("43.508133, 16.440193")
        compose.onNodeWithText("2.4 MB").performScrollTo().assertIsDisplayed()
        // This gallery service does not know them yet.
        compose.onNodeWithText("Comments").assertDoesNotExist()

        // The first photo is followed by the last one when going backwards.
        compose.onNodeWithContentDescription("Previous photo").performClick()
        waitForPhoto(40)
        compose.activityRule.scenario.recreate()
        waitForPhoto(40)

        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_40.jpg"))
        compose.onNodeWithContentDescription("IMG_40.jpg").assertIsDisplayed()
    }

    @Test
    fun fadesAndRestoresPhotoArrows() {
        openPhoto()
        val next = compose.onNodeWithContentDescription("Next photo")
        // The white chevron loses contrast against its circle as both fade over the photo.
        fun contrast(): Float {
            val pixels = next.captureToImage().toPixelMap()
            val row = (pixels.width / 4 until pixels.width * 3 / 4).map { pixels[it, pixels.height / 2].red }
            return row.max() - row.min()
        }
        val initial = contrast()
        compose.mainClock.advanceTimeBy(6_000)
        assertTrue(contrast() / initial in 0.2f..0.4f)
        next.performTouchInput { click() }
        waitForPhoto(2)
        val restored = contrast()
        assertTrue(restored > initial * 0.6f)
        compose.mainClock.advanceTimeBy(3_000)
        assertEquals(restored, contrast(), 0.05f)
        compose.mainClock.advanceTimeBy(3_000)
        assertTrue(contrast() / restored in 0.2f..0.4f)
    }

    @Test
    fun hiddenArrowsLetThePhotoReceiveTheRevealTap() {
        openPhoto()
        val photo = compose.onNodeWithContentDescription("IMG_1.jpg")
        val previous = compose.onNodeWithContentDescription("Previous photo")
        val next = compose.onNodeWithContentDescription("Next photo")
        fun tapMiddle() {
            photo.performTouchInput { click() }
            compose.mainClock.advanceTimeBy(500)
        }
        compose.mainClock.advanceTimeBy(6_000)
        tapMiddle()
        previous.assertDoesNotExist()
        next.assertDoesNotExist()
        photo.performTouchInput { click(Offset(width - 36.dp.toPx(), centerY)) }
        compose.mainClock.advanceTimeBy(500)
        waitForPhoto(1)
        next.assertIsDisplayed()
        tapMiddle()
        next.assertDoesNotExist()
        tapMiddle()
        previous.assertIsDisplayed()
        next.assertIsDisplayed()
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
        compose.onNodeWithText("Photo 1 of 40", substring = true).assertIsDisplayed()

        photo.performTouchInput { doubleClick() }
        assertEquals(0.dp, photo.leftEdge())
        photo.performTouchInput { swipeLeft() }
        waitForPhoto(2)
        compose.onNodeWithContentDescription("Next photo").assertIsDisplayed()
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
        // Next to the photo, but still on the area that is swiped.
        compose.onNode(isRoot()).performTouchInput { down(1, center + Offset(0f, 200f)) }
        assertEquals(0.dp, photo.leftEdge())
    }

    @Test
    fun returnsToTheSamePlaceAfterAndroidClosedTheApp() {
        openAlbum()
        compose.onNode(hasScrollToIndexAction()).apply {
            performScrollToNode(hasContentDescription("IMG_35.jpg"))
            performTouchInput { swipeUp(startY = centerY, endY = centerY - height / 8f, durationMillis = 1000) }
        }
        val photo = compose.onNodeWithContentDescription("IMG_35.jpg")
        val position = photo.assertIsDisplayed().placeInWindow()

        // Only what the app saved is left, and the session has to be loaded again.
        val signIn = FakeSignIn(AuthStatus.Loading)
        app.connect(signIn, gallery)
        compose.activityRule.scenario.onActivity { it.lifecycle.addObserver(ForgetViewModels(it)) }
        compose.activityRule.scenario.recreate()
        compose.onNodeWithText("Summer in Split").assertDoesNotExist()
        signIn.status.value = FakeSignIn.ADA
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_35.jpg"), TIMEOUT)
        assertEquals(position, photo.placeInWindow())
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
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown() }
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
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown() }
        waitFor("Your session is invalid or expired. Sign in again.")
        compose.onNodeWithText("Summer in Split").assertDoesNotExist()
        compose.onNodeWithText("Sign in again").performClick()
        waitFor("Log in with Google")
    }

    @Test
    fun tellsAUserWithoutAlbumsHowToGetAccess() {
        waitFor("Summer in Split")
        gallery.onlyAnswer = FakeGallery.Answer(403, """{"error":"Join an album.","code":"no_membership"}""")
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown() }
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
        waitFor("Sample weekend")
        compose.onNodeWithText("Demo session", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Create album").performClick()
        compose.onNodeWithText("Title").performTextReplacement("Demo album")
        compose.onNodeWithText("Save").performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("All albums", substring = true).performClick()
        // The list only has the albums on the screen.
        val albums = compose.onNode(hasScrollToIndexAction())
        compose.waitUntil(TIMEOUT) { runCatching { albums.performScrollToNode(hasText("Demo album")) }.isSuccess }
        waitFor("No photos", substring = true)

        // The system's photo picker is not part of the app, so this adds the photo behind it.
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        val bitmap = Bitmap.createBitmap(60, 40, Bitmap.Config.ARGB_8888)
        val bytes = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        runBlocking {
            val album = demo.albumListing().items.single { it.title == "Demo album" }.id
            demo.addPhoto(album, "batch", 0, UploadFile("demo.png", bytes)) {}
        }
        compose.onNodeWithText("Demo album").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("demo.png"), TIMEOUT)
        compose.onNodeWithText("Add photos").assertExists()
        compose.activityRule.scenario.recreate()
        compose.waitUntilExactlyOneExists(hasContentDescription("demo.png"), TIMEOUT)
        compose.onNodeWithContentDescription("demo.png").performClick()
        waitFor("Photo 1 of 1", substring = true)
        chooseForPhoto("Delete photo")
        waitFor("can be restored for 30 days.", substring = true)
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("Details").performClick()
        compose.onNodeWithText("Open recycle bin").performScrollTo().performClick()
        waitFor("Deleted by Demo Admin", substring = true)
        compose.onNodeWithContentDescription("Restore demo.png").performClick()
        waitFor("The recycle bin is empty.")
        goBack()
        waitFor("Photos")
        compose.onNodeWithText("Photos").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("demo.png"), TIMEOUT)
        compose.onNodeWithContentDescription("Demo Admin · Profile. Open your profile").performClick()
        waitFor("demo.admin@example.com")
        compose.onNodeWithText("Local demo (no account)").assertExists()

        compose.onNodeWithText("Log out").performScrollTo().performClick()
        waitFor("Continue as demo admin")
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor("Sample weekend")
        assertEquals(emptyList<Any>(), gallery.requests + gallery.downloads)
    }

    @Test
    fun offersTheDemoWhileClerkKeepsLoading() {
        waitFor("Summer in Split")
        authentication.status.value = AuthStatus.Loading
        waitFor("Continue as demo admin")
        compose.onNodeWithText("Continue as demo admin").performClick()
        waitFor("Sample weekend")
        authentication.status.value = AuthStatus.SignedOut
        compose.waitForIdle()
        compose.onNodeWithText("Sample weekend").assertIsDisplayed()
    }

    @Test
    fun opensTheDemoInsteadOfAnAccountWithoutAccess() {
        waitFor("Summer in Split")
        gallery.onlyAnswer = FakeGallery.Answer(403, """{"error":"Join an album.","code":"no_membership"}""")
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown() }
        waitFor("Sign out and try the demo")
        compose.onNodeWithText("Sign out and try the demo").performClick()
        waitFor("Sample weekend")
        assertEquals(AuthStatus.SignedOut, authentication.status.value)
    }

    @Test
    fun editsAlbumAndUsesTheRecordEtag() {
        openAlbum()
        compose.onNodeWithText("Details").performClick()
        compose.onNodeWithText("Edit details").performClick()
        compose.onAllNodes(hasSetTextAction())[0].performTextReplacement("Updated album")
        compose.onNodeWithText("Save").performClick()
        waitFor("Updated album")
        assertEquals("album1", gallery.requests.first { it.method == "PATCH" }.header("If-Match"))
    }

    @Test
    fun selectsCoverAndDeletesPhotoAfterConfirmation() {
        openPhoto()
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitForPhoto(2)
        chooseForPhoto("Set as album cover")
        compose.waitUntil(TIMEOUT) { gallery.requests.any { it.method == "PUT" } }
        waitFor("Album cover", substring = true)
        chooseForPhoto("Delete photo")
        waitFor("Delete photo IMG_2.jpg?")
        assertTrue(gallery.requests.none { it.method == "DELETE" })
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("Summer in Split")
        compose.onNodeWithContentDescription("IMG_2.jpg").assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_1.jpg").assertExists()
    }

    @Test
    fun restoresAndPermanentlyDeletesPhotosOfTheRecycleBin() {
        openPhoto()
        chooseForPhoto("Delete photo")
        waitFor("Delete photo IMG_1.jpg?")
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("“IMG_1.jpg” moved to the recycle bin.")
        openTool("Open recycle bin")
        waitFor("Deleted by Ada", substring = true)
        compose.onNodeWithContentDescription("Restore IMG_1.jpg").performClick()
        waitFor("“IMG_1.jpg” restored to “Summer in Split”.")
        waitFor("The recycle bin is empty.")
        goBack()
        compose.onNodeWithText("Photos").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)

        compose.onNodeWithContentDescription("IMG_1.jpg").performClick()
        waitForPhoto(1)
        chooseForPhoto("Delete photo")
        waitFor("Delete photo IMG_1.jpg?")
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("“IMG_1.jpg” moved to the recycle bin.")
        openTool("Open recycle bin")
        compose.waitUntilExactlyOneExists(hasContentDescription("Delete IMG_1.jpg permanently"), TIMEOUT)
        compose.onNodeWithContentDescription("Delete IMG_1.jpg permanently").performClick()
        waitFor("This cannot be undone.", substring = true)
        assertTrue(gallery.requests.none { it.method == "DELETE" && it.url.encodedPath == "/api/albums/split/bin/1" })
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("“IMG_1.jpg” deleted.")
        assertEquals(1, gallery.requests.count { it.method == "DELETE" && it.url.encodedPath == "/api/albums/split/bin/1" })
    }

    @Test
    fun movesExtraCopiesToTheRecycleBin() {
        gallery.identicalPhotos = setOf(1, 3, 5)
        openAlbum()
        openTool("Find duplicates")
        waitFor("3 identical photos")
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Delete 2 other copies"))
        compose.onNodeWithText("Delete 2 other copies").performClick()
        waitFor("Delete extra copies?")
        compose.onNodeWithText("Delete", substring = false).performClick()
        waitFor("No two photos in this album are exact copies of each other.")
        // The cover stays.
        assertEquals(
            listOf("/api/albums/split/photos/3", "/api/albums/split/photos/5"),
            gallery.requests.filter { it.method == "DELETE" }.map { it.url.encodedPath },
        )
    }

    @Test
    fun membersCanBeReadButSelfRoleCannotBeChanged() {
        openAlbum()
        compose.onNodeWithText("People").performClick()
        waitFor("other@example.com")
        compose.onNodeWithContentDescription("Role for Ada: Admin").assertDoesNotExist()
        compose.onNodeWithContentDescription("Role for Other: Reader").performClick()
        compose.onNode(hasText("Contributor") and hasAnyAncestor(isPopup())).performClick()
        compose.waitUntil(TIMEOUT) { gallery.requests.any { it.method == "PATCH" } }
        val request = gallery.requests.first { it.method == "PATCH" }
        assertEquals("/api/albums/split/users/other", request.url.encodedPath)
        assertEquals("u2", request.header("If-Match"))
    }

    @Test
    fun showsAndFiltersWhoHasAccess() {
        waitFor("Summer in Split")
        chooseInMenu("Who has access")
        waitFor("Ada (you)")
        compose.onNodeWithText("2 people.").assertIsDisplayed()
        compose.onNodeWithText("Name or email").performTextInput("OTHER@")
        waitFor("1 of 2 people matches.")
        compose.onNodeWithText("Ada (you)").assertDoesNotExist()
        compose.onNodeWithText("Summer in Split").performScrollTo().performClick()
        waitFor("Current user", substring = true)
        goBack()
        waitFor("1 of 2 people matches.")
        compose.onNodeWithText("Clear filters").performClick()
        waitFor("Ada (you)")
        // The user only reads this one.
        assertTrue(gallery.requests.none { it.url.encodedPath == "/api/albums/weekend/users" })
    }

    @Test
    fun readerCannotEditUploadOrDelete() {
        waitFor("Family weekend")
        compose.onNodeWithText("Family weekend").performClick()
        waitFor("This album is empty.")
        compose.onNodeWithText("Add photos").assertDoesNotExist()
        compose.onNodeWithText("People").assertExists()
        compose.onNodeWithText("Details").performClick()
        waitFor("Not set")
        compose.onNodeWithText("Edit details").assertDoesNotExist()
        compose.onNodeWithText("Delete album").assertDoesNotExist()
        compose.onNodeWithText("Open recycle bin").assertDoesNotExist()
        compose.onNodeWithText("Find duplicates").assertDoesNotExist()
    }

    @Test
    fun filtersAlbumsWhenTheServiceCannotSearchForPhotos() {
        waitFor("Summer in Split")
        compose.onNodeWithText("Search photos and albums").assertDoesNotExist()
        compose.onNodeWithContentDescription("Search albums").performScrollTo().performTextInput("weekend")
        compose.waitUntilDoesNotExist(hasText("Summer in Split"), TIMEOUT)
    }

    @Test
    fun remembersTheChosenViewAndOpensAlbumsFromTheMenu() {
        waitFor("Summer in Split")
        compose.onNodeWithText("Not a member", substring = true).assertExists()
        compose.onNodeWithContentDescription("Timeline").performClick()
        waitFor("June 2026")
        compose.activityRule.scenario.recreate()
        waitFor("June 2026")
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("June").performClick()
        compose.waitUntilDoesNotExist(hasTestTag("menu"), TIMEOUT)
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("June").assertIsSelected()
        compose.menuItem("Summer in Split").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
        goBack()
        waitFor("June 2026")
    }

    @Test
    fun showsUploadersAsChosenInSettings() {
        val ana = hasContentDescription("Uploaded by Ana Kova")
        val self = hasContentDescription("Uploaded by You")
        openAlbum()
        compose.onNode(ana).assertDoesNotExist()
        // A mouse, as the finger of openAlbum() cannot hover.
        compose.onNodeWithContentDescription("IMG_1.jpg").performMouseInput { moveTo(center) }
        compose.waitUntilExactlyOneExists(ana, TIMEOUT)

        chooseUploader("Always")
        compose.waitUntilExactlyOneExists(ana, TIMEOUT)
        compose.onNode(self).assertDoesNotExist()
        chooseUploader("Only for other people's photos")
        compose.waitUntilExactlyOneExists(ana, TIMEOUT)
        compose.onNode(self).assertExists()

        chooseUploader("Never")
        compose.onNode(ana).assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_1.jpg").performClick()
        waitForPhoto(1)
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor("Ana Kova")
        compose.onNodeWithContentDescription("Previous photo").performClick()
        waitForPhoto(40)
        waitFor("Unknown")
    }

    @Test
    fun keepsTheSettings() {
        waitFor("Albums")
        chooseInMenu("Settings")
        waitFor("Every choice here is saved on this phone only.")
        compose.onNodeWithText("Dark").performScrollTo().performClick()
        assertAppearance(dark = true)
        compose.onNodeWithContentDescription("Rose").performScrollTo().performClick()
        compose.onNodeWithText("2026-12-31").performScrollTo().performClick()
        compose.onNodeWithText("Installed version: ", substring = true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Open storage overview").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        waitFor("Every choice here is saved on this phone only.")
        compose.onNodeWithContentDescription("Rose").performScrollTo().assertIsSelected()
        compose.onNodeWithText("2026-12-31").performScrollTo().assertIsSelected()
        goBack()
        waitFor("Albums")
    }

    /** Changes a setting, and returns to the album. */
    private fun chooseUploader(text: String) {
        chooseInMenu("Settings")
        waitFor("Show who uploaded a photo")
        compose.onNodeWithText(text).performScrollTo().performClick()
        goBack()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
    }

    @Test
    fun showsAPhotoInFullScreen() {
        openPhoto()
        compose.onNodeWithContentDescription("Full screen").performClick()
        compose.waitUntilDoesNotExist(hasText("Photo 1 of 40", substring = true), TIMEOUT)
        waitFor("Exit full screen")
        // The buttons leave the photo alone after a while, and return with a touch.
        compose.waitUntilDoesNotExist(hasText("Exit full screen"), TIMEOUT)
        val photo = compose.onNodeWithContentDescription("IMG_1.jpg")
        photo.performTouchInput { click() }
        compose.waitUntilExactlyOneExists(hasText("Exit full screen"), TIMEOUT)
        goBack()
        waitForPhoto(1)
        goBack()
        compose.waitUntilExactlyOneExists(hasText("People"), TIMEOUT)
    }

    @Test
    fun correctsTheDateOfPhotos() {
        openPhoto()
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor("From the album date")
        // The month and the day are known from the album already.
        compose.onNodeWithText("Edit date").performScrollTo().performClick()
        saveYear("1987")
        waitFor("Set by an album editor")
        compose.onNodeWithContentDescription("Close").performClick()

        compose.waitUntilExactlyOneExists(hasText("Select"), TIMEOUT)
        compose.onNodeWithText("Select").performClick()
        compose.onNodeWithText("Select all").performClick()
        waitFor("40 selected")
        compose.onNodeWithContentDescription("More actions").performClick()
        compose.onNodeWithText("Change date").performClick()
        saveYear("1994")
        waitFor("1994")
        val dates = gallery.requests.filter { it.method == "PATCH" }.map { request ->
            Json.parseToJsonElement(Buffer().also { request.body!!.writeTo(it) }.readUtf8()).jsonObject
        }
        assertEquals(listOf("1987-06-14", "1994"), dates.map { it.getValue("date").jsonPrimitive.content })
        assertEquals(listOf(1, 40), dates.map { it.getValue("photoIds").jsonArray.size })
    }

    private fun saveYear(year: String) {
        waitFor("Save date")
        compose.onNodeWithText("Year").performTextReplacement(year)
        compose.onNodeWithText("Save date").performClick()
        compose.waitUntilDoesNotExist(hasText("Save date"), TIMEOUT)
    }

    private fun openMenu() {
        compose.onNodeWithContentDescription("Menu").performClick()
        waitFor("Your profile")
    }

    private fun chooseInMenu(text: String) {
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem(text).performClick()
    }

    private fun chooseForPhoto(text: String) {
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText(text).performClick()
    }

    private fun openTool(action: String) {
        compose.onNodeWithText("Details").performClick()
        compose.waitUntilExactlyOneExists(hasText(action), TIMEOUT)
        compose.onNodeWithText(action).performScrollTo().performClick()
    }

    private fun goBack() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    private fun openAlbum() {
        waitFor("Summer in Split")
        compose.onNodeWithText("Summer in Split").performClick()
        compose.waitUntilExactlyOneExists(hasContentDescription("IMG_1.jpg"), TIMEOUT)
    }

    private fun openPhoto() {
        openAlbum()
        compose.onNodeWithContentDescription("IMG_1.jpg").performClick()
        waitForPhoto(1)
    }

    /** Where the photo begins, which is outside of the screen while it is enlarged. */
    private fun SemanticsNodeInteraction.leftEdge() = getUnclippedBoundsInRoot().left

    /**
     * Where the item is and how large, clipped or not. Not measured from the root: on Android 15 the
     * root starts below the status bar after recreate(), but not after Android really closed the app.
     */
    private fun SemanticsNodeInteraction.placeInWindow() =
        fetchSemanticsNode().let { Rect(it.positionInWindow, it.size.toSize()) }

    private fun waitFor(text: String, substring: Boolean = false) =
        compose.waitUntilAtLeastOneExists(hasText(text, substring), TIMEOUT)

    private fun waitForPhoto(number: Int) = waitFor("Photo $number of 40", substring = true)

    private companion object {
        const val PROFILE = "Ada Lovelace · Profile. Open your profile"
        const val TIMEOUT = 10_000L
    }
}

/** View models survive when an activity is recreated, but not when Android removes the app from memory. */
private class ForgetViewModels(private val activity: MainActivity) : DefaultLifecycleObserver {
    override fun onDestroy(owner: LifecycleOwner) = activity.viewModelStore.clear()
}
