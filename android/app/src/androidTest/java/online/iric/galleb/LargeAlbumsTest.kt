package online.iric.galleb

import android.Manifest
import android.app.Activity
import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.KeyEvent
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onParent
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Interceptor
import okhttp3.Request
import okio.Buffer
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.ui.ViewSettings
import online.iric.galleb.ui.formatDate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * An album with many photos shows these before their details are there, and loads the details only of photos that somebody
 * looks at or works with.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class LargeAlbumsTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as TestApplication
    private val gates = mutableListOf<Gate>()
    private lateinit var gallery: FakeGallery
    private lateinit var activity: ActivityScenario<MainActivity>

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
    }

    @get:Rule
    val compose = createEmptyComposeRule()

    @After
    fun close() {
        gates.forEach(Gate::open)
        activity.close()
    }

    @Test
    fun showsPhotosBeforeTheirDetails() {
        connect()
        val details = hold { it.isDetails }
        openAlbum()
        waitFor(hasContentDescription("Photo"))
        waitFor(hasText("January 2026"))
        waitFor(hasText("1000 photos", substring = true))
        assertEquals(0, count(hasContentDescription("IMG_", substring = true)))

        details.open()
        waitFor(hasContentDescription("IMG_4.jpg"))
        assertEquals(listOf(4, 3, 2, 1), inReadingOrder(1, 2, 3, 4))

        // The photos on the way to a month far away are left out.
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.menuItem("September").performClick()
        waitFor(hasContentDescription("IMG_976.jpg"))
        val asked = askedIds()
        assertTrue("${asked.size}", asked.size <= 300)
        assertEquals(asked.size, asked.distinct().size)
        assertEquals(0, gallery.requests.count { it.url.encodedPath == "/api/albums/split/photos" })
    }

    @Test
    fun opensALinkedPhotoBeforeTheList() {
        connect()
        val list = hold { it.isList }
        open(GalleryLink("split", "700"))
        waitFor(hasContentDescription("IMG_700.jpg"))
        assertEquals(0, count(hasText(" of ", substring = true)))
        // On a phone the menu has the slideshow.
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNode(hasText("Slideshow") and hasAnyAncestor(isPopup())).assertIsNotEnabled()
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)

        list.open()
        waitForPhoto(697)
        compose.onNodeWithContentDescription("IMG_700.jpg").assertIsDisplayed()
        compose.onNodeWithContentDescription("Next photo").performClick()
        waitForPhoto(698)
        waitFor(hasContentDescription("IMG_699.jpg"))
        goBack()
        waitFor(hasContentDescription("IMG_699.jpg"))
        compose.onNodeWithContentDescription("IMG_699.jpg").assertIsDisplayed()
    }

    @Test
    fun closesALinkedPhotoWhenItsAlbumCannotBeRead() {
        connect()
        val list = hold { it.isList }
        open(GalleryLink("split", "700"))
        waitFor(hasContentDescription("IMG_700.jpg"))
        gallery.onlyAnswer = FakeGallery.Answer(404, """{"error":"There is no such album."}""")
        list.open()
        compose.waitUntilDoesNotExist(hasContentDescription("IMG_700.jpg"), TIMEOUT)
        waitFor(hasText("Album not found"))
    }

    @Test
    fun loadsTheDetailsOfAllChosenPhotosBeforeTheQuestion() {
        connect()
        openAlbum()
        waitFor(hasContentDescription("IMG_4.jpg"))
        choose("IMG_4.jpg")
        compose.onNodeWithText("Select all").performClick()
        waitFor(hasText("1000 selected"))

        val details = hold { it.isDetails }
        compose.onNodeWithContentDescription("Delete").performClick()
        waitFor(hasText(LOADING))
        details.fail()
        waitFor(hasText("You appear to be offline.", substring = true))
        compose.onNodeWithText("Retry").performClick()
        waitFor(hasText("Delete 1000 photos?"))
        assertEquals(1_000, askedIds().distinct().size)
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("1000 selected").assertIsDisplayed()
        assertEquals(0, gallery.requests.count { it.method == "DELETE" })
    }

    @Test
    fun forgetsChosenPhotosThatAreGone() {
        connect()
        val details = hold { it.isDetails }
        openAlbum()
        waitFor(hasContentDescription("Photo"))
        choose("Photo")
        gallery.removedPhotos += "4"
        compose.onNodeWithContentDescription("Delete").performClick()
        waitFor(hasText(LOADING))
        details.open()
        waitFor(hasText("The selected photos are no longer in the album."))
        waitFor(hasText("999 photos", substring = true))
        compose.onNodeWithText("1 selected").assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_3.jpg").assertIsDisplayed()
        compose.onNodeWithContentDescription("IMG_4.jpg").assertDoesNotExist()
    }

    /** The file picker belongs to another app, so it is not opened and only answers. */
    @Test
    fun downloadsPhotosWhoseDetailsWereMissing() {
        // Otherwise Android covers the app with a question when the download starts.
        if (Build.VERSION.SDK_INT >= 33) {
            instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        connect()
        val details = hold { it.isDetails }
        openAlbum()
        waitFor(hasContentDescription("Photo"))
        choose("Photo")
        repeat(2) { compose.onAllNodes(hasContentDescription("Photo"))[it + 1].performClick() }
        waitFor(hasText("3 selected"))
        gallery.removedPhotos += "3"

        val file = File(app.cacheDir, "large-album.zip")
        val picker = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent) =
                if (intent.action != Intent.ACTION_CREATE_DOCUMENT) null
                else Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().setData(Uri.fromFile(file)))
        }
        instrumentation.addMonitor(picker)
        try {
            compose.onNodeWithContentDescription("Download").performClick()
            waitFor(hasText("Preparing the download of “Summer in Split”"))
            details.open()
            waitFor(hasText("Not everything was downloaded"))
            compose.onNodeWithText("1 photo is no longer in the album.", substring = true).assertIsDisplayed()
            val packed = ZipInputStream(file.inputStream()).use { zip -> generateSequence { zip.nextEntry?.name }.toSet() }
            assertEquals(setOf("IMG_2.jpg", "IMG_4.jpg"), packed)
        } finally {
            instrumentation.removeMonitor(picker)
            file.delete()
        }
    }

    @Test
    fun looksForDuplicatesInAllPhotos() {
        connect()
        gallery.identicalPhotos = setOf(1, 500, 999)
        openAlbum()
        waitFor(hasContentDescription("IMG_4.jpg"))
        val details = hold { it.isDetails }
        compose.onNodeWithText("Details").performClick()
        waitFor(hasText("Find duplicates"))
        compose.onNodeWithText("Find duplicates").performScrollTo().performClick()
        waitFor(hasText("Checking for duplicates…"))
        details.fail()
        waitFor(hasText("You appear to be offline.", substring = true))
        compose.onNodeWithText("No two photos in this album", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Retry").performClick()
        waitFor(hasText("3 identical photos"))
    }

    @Test
    fun theViewerWaitsForTheDetailsOfItsPhoto() {
        connect(FakeGallery(COUNT, edits = FakeEdits(), captured = ::captured))
        val details = hold { it.isDetails }
        openPhoto("Photo", 1)
        compose.onNodeWithContentDescription("Photo information").performClick()
        // Nobody knows yet who added it, and what this person may do with it.
        waitFor(hasText("…"))
        compose.onNodeWithContentDescription("More").performClick()
        val actions = listOf("View original", "Edit photo", "Delete photo")
        actions.forEach { compose.onNode(hasText(it) and hasAnyAncestor(isPopup())).assertIsNotEnabled() }

        details.open()
        waitFor(hasText("IMG_4.jpg"))
        actions.forEach { compose.onNode(hasText(it) and hasAnyAncestor(isPopup())).assertIsEnabled() }
        compose.onNodeWithText("…").assertDoesNotExist()
    }

    @Test
    fun theStripStaysWhereSomebodyScrolledIt() {
        connect()
        val details = hold { it.isDetails }
        openPhoto("Photo", 1)
        compose.onNodeWithContentDescription("Photo 1 of $COUNT").onParent().performScrollToIndex(40)
        details.open()
        waitFor(hasContentDescription("IMG_4.jpg"))
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Photo 41 of $COUNT").assertIsDisplayed()

        // A photo further on is gone when the album is loaded again.
        gallery.removedPhotos += "900"
        comeBack()
        waitForPhoto(1, total = 999)
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Photo 41 of 999").assertIsDisplayed()
    }

    @Test
    fun keepsTypedTextWhileTheAlbumLoadsAgain() {
        connect(FakeGallery(COUNT, edits = FakeEdits(), captured = ::captured))
        openPhoto("IMG_4.jpg", 1)
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor(hasText("Add caption and tags"))
        compose.onNodeWithText("Add caption and tags").performScrollTo().performClick()
        compose.onNodeWithText("Caption").performTextInput("The first swim.")
        val details = hold { it.isDetails }
        comeBack()
        compose.waitUntil(TIMEOUT) { details.isHolding }
        compose.onNodeWithText("The first swim.").assertIsDisplayed()
        gallery.removedPhotos += "3"
        details.open()
        waitForPhoto(1, total = 999)
        compose.onNodeWithText("The first swim.").assertIsDisplayed()
    }

    @Test
    fun showsTheNextPhotoWhenTheOpenOneIsGone() {
        connect()
        openPhoto("IMG_3.jpg", 2)
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Delete photo").performClick()
        waitFor(hasText("Delete photo IMG_3.jpg?"))
        gallery.removedPhotos += "3"
        val lists = gallery.requests.count { it.isList }
        comeBack()
        compose.waitUntil(TIMEOUT) { gallery.requests.count { it.isList } > lists }
        Thread.sleep(1_000)
        // The question never moves on to another photo.
        compose.onNodeWithText("Delete photo IMG_3.jpg?").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        waitFor(hasText("That photo is no longer in the album."))
        waitForPhoto(2, total = 999)
        compose.onNodeWithContentDescription("IMG_2.jpg").assertIsDisplayed()
        compose.onNodeWithText("Delete photo IMG_", substring = true).assertDoesNotExist()
    }

    @Test
    fun keepsKnownDetailsWhileTheAlbumLoadsAgain() {
        connect(FakeGallery(COUNT, uploads = FakeUploads(), captured = ::captured))
        openAlbum()
        waitFor(hasContentDescription("IMG_4.jpg"))
        val details = hold { it.isDetails }
        compose.addPhotos(listOf(testPhoto("IMG_1001.jpg", copy = 1_001)))
        compose.waitUntil(TIMEOUT) { gallery.requests.count { it.isList } > 1 && details.isHolding }
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasContentDescription("IMG_4.jpg"))
        compose.onNodeWithContentDescription("IMG_4.jpg").assertIsDisplayed()
        gallery.removedPhotos += "4"
        details.open()
        compose.waitUntilDoesNotExist(hasContentDescription("IMG_4.jpg"), TIMEOUT)
        compose.onNodeWithContentDescription("IMG_3.jpg").assertIsDisplayed()
    }

    @Test
    fun answersThatArriveLateChangeNothing() {
        connect()
        val late = hold { it.url.encodedPath == "/api/albums" || it.isDetails }
        repeat(3) {
            openAlbum()
            waitFor(hasContentDescription("Photo"))
            goBack()
            waitFor(hasText("Family weekend"))
        }
        comeBack()
        openAlbum()
        waitFor(hasContentDescription("Photo"))
        assertTrue(gallery.requests.count { it.url.encodedPath == "/api/albums" } > 1)
        late.open()
        waitFor(hasContentDescription("IMG_4.jpg"))
        Thread.sleep(1_000)
        waitFor(hasText("1000 photos", substring = true))
        compose.onNodeWithText("This album is empty.").assertDoesNotExist()
        compose.onNodeWithContentDescription("IMG_4.jpg").assertIsDisplayed()
    }

    @Test
    fun showsTheDayOfAPhotoWithATime() {
        connect()
        openPhoto("IMG_4.jpg", 1)
        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor(hasText("Edit date"))
        compose.onNodeWithText(app.resources.formatDate("2026-01-01")).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Edit date").performScrollTo().performClick()
        waitFor(hasText("Save date"))
        compose.onNode(hasText("2026") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        compose.onNodeWithText("Save date").performClick()
        compose.waitUntilDoesNotExist(hasText("Save date"), TIMEOUT)
        val change = gallery.requests.single { it.method == "PATCH" }.json()
        assertEquals("2026-01-01", change.getValue("date").jsonPrimitive.content)
    }

    @Test
    fun loadsAlbumsOfAnOlderServiceAsBefore() {
        connect(FakeGallery(120, listSize = 0, captured = ::captured))
        openAlbum()
        waitFor(hasContentDescription("IMG_4.jpg"))
        val pages = gallery.requests.filter { it.url.encodedPath == "/api/albums/split/photos" }.map { it.url.queryParameter("cursor") }
        assertEquals(listOf(null, "50", "100"), pages.take(3))
        choose("IMG_4.jpg")
        compose.onNodeWithText("Select all").performClick()
        compose.onNodeWithContentDescription("Delete").performClick()
        waitFor(hasText("Delete 120 photos?"))
        assertEquals(0, gallery.requests.count { it.isList || it.isDetails })
    }

    /** Keeps the answers to some requests back until the test opens it. */
    private class Gate(private val holds: (Request) -> Boolean) : (Interceptor.Chain) -> Unit {
        private val opened = CountDownLatch(1)

        @Volatile
        private var fails = false

        @Volatile
        var isHolding = false
            private set

        override fun invoke(chain: Interceptor.Chain) {
            if (opened.count == 0L || !holds(chain.request())) return
            isHolding = true
            // A call that the app has given up no longer takes the place of others.
            while (!opened.await(10, TimeUnit.MILLISECONDS) && !chain.call().isCanceled()) Unit
            if (fails) throw IOException("The test lets this request fail.")
        }

        fun open() = opened.countDown()

        /** The requests that wait get no answer. Later ones do. */
        fun fail() {
            fails = true
            open()
        }
    }

    private fun hold(which: (Request) -> Boolean) = Gate(which).also {
        gates += it
        gallery.beforeAnswer = it
    }

    private val Request.isList get() = method == "GET" && url.encodedPath == "/api/albums/split/photo-list"
    private val Request.isDetails get() = method == "POST" && url.encodedPath == "/api/albums/split/photo-list"

    private fun Request.json() = Json.parseToJsonElement(Buffer().also { body!!.writeTo(it) }.readUtf8()).jsonObject

    /** The photos whose details were asked for. */
    private fun askedIds() = gallery.requests.filter { it.isDetails }
        .flatMap { request -> request.json().getValue("photoIds").jsonArray.map { it.jsonPrimitive.content } }

    private fun connect(gallery: FakeGallery = FakeGallery(COUNT, captured = ::captured)) {
        this.gallery = gallery
        app.connect(FakeSignIn(), gallery)
        activity = ActivityScenario.launch(MainActivity::class.java)
        waitFor(hasText("Summer in Split"))
    }

    private fun openAlbum() = compose.onNodeWithText("Summer in Split").performClick()

    private fun openPhoto(name: String, position: Int) {
        openAlbum()
        waitFor(hasContentDescription(name))
        compose.onAllNodes(hasContentDescription(name))[0].performClick()
        waitForPhoto(position)
    }

    /** Like a tap on the link in another app. */
    private fun open(link: GalleryLink) {
        compose.waitForIdle()
        val view = Intent(Intent.ACTION_VIEW, Uri.parse(link.address)).addCategory(Intent.CATEGORY_BROWSABLE)
        val covers = instrumentation.addMonitor(LinkActivity::class.java.name, null, false)
        app.startActivity(view.setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        checkNotNull(covers.waitForActivityWithTimeout(TIMEOUT))
        compose.waitUntil(TIMEOUT) { activity.state == Lifecycle.State.RESUMED }
    }

    /** Like somebody who used another app for a while. */
    private fun comeBack() {
        activity.moveToState(Lifecycle.State.CREATED)
        activity.moveToState(Lifecycle.State.RESUMED)
    }

    private fun goBack() = activity.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    /** Starts a selection with the first photo of this name. */
    private fun choose(name: String) {
        compose.onAllNodes(hasContentDescription(name))[0].performTouchInput { longClick() }
        waitFor(hasText("1 selected"))
    }

    private fun inReadingOrder(vararg numbers: Int): List<Int> {
        fun place(number: Int) = compose.onNodeWithContentDescription("IMG_$number.jpg").fetchSemanticsNode().positionInRoot
        return numbers.sortedWith(compareBy({ place(it).y }, { place(it).x }))
    }

    private fun count(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().size

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private fun waitForPhoto(number: Int, total: Int = COUNT) = waitFor(hasText("Photo $number of $total", substring = true))

    private companion object {
        const val COUNT = 1_000
        const val LOADING = "Loading the details of the selected photos…"
        const val TIMEOUT = 15_000L

        /** Four photos of each day, and the later ones were added first. So photo 4 is the first one. */
        fun captured(number: Int): String {
            val place = number - 1
            return "${LocalDate.of(2026, 1, 1).plusDays(place / 4L)} ${18 - 3 * (place % 4)}:05".replace(" 9:", " 09:")
        }
    }
}
