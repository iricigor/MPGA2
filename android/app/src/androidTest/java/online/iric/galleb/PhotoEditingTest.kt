package online.iric.galleb

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.exifinterface.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.CountDownLatch
import kotlin.math.abs
import kotlinx.coroutines.runBlocking
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.NO_EDIT
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoSize
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.StoredFile
import online.iric.galleb.gallery.colors
import online.iric.galleb.gallery.renderEdit
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class PhotoEditingTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery())
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun editsAPhotoAndGoesBackToTheOriginal() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
        compose.onNodeWithText("Sample weekend").performClick()
        waitFor(hasText("Slideshow"))
        openPhoto(PHOTO, "Photo 4 of 6")
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        val album = runBlocking { demo.albumListing().items.single { it.title == "Sample weekend" }.id }
        val id = runBlocking { demo.photos(album) }.single { it.name == PHOTO }.id
        fun photo() = runBlocking { demo.photo(album, id) }
        fun original() = runBlocking { demo.photoReader().read(photo().image(album, PhotoVariant.Original)).use { it.readByteArray() } }
        val before = original()

        openEditor()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        compose.onNodeWithContentDescription("Straighten 1 degree to the right").performScrollTo().performClick()
        // Drags the upper left corner to the middle.
        val box = compose.onNodeWithContentDescription("Crop").fetchSemanticsNode().boundsInRoot
        val layer = compose.onNodeWithTag("crop-layer")
        val start = layer.fetchSemanticsNode().boundsInRoot.topLeft
        layer.performTouchInput { swipe(box.topLeft - start, box.center - start, durationMillis = 400) }
        compose.onNodeWithText("Light and color").performScrollTo().performClick()
        val brightness = compose.onNodeWithContentDescription("Brightness").performScrollTo()
        brightness.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(20f)) }
        brightness.performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(90f)) }
        compose.onNodeWithContentDescription("Undo").performScrollTo().performClick()

        // The way back does not lose the changes.
        compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        waitFor(hasText("Save or cancel the changes first."))
        assertNull(photo().edit)
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Photo 4 of 6", substring = true))
        val edit = checkNotNull(photo().edit)
        assertEquals(NO_EDIT.copy(turns = 1, angle = 1, crop = edit.crop, brightness = 20), edit)
        for (part in with(edit.crop) { listOf(x, y, width, height) }) assertEquals(0.5, part, 0.05)
        assertArrayEquals(before, original())

        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor(hasText("Edited"))
        compose.onNodeWithText("Download edited version").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Download original").performScrollTo().assertIsDisplayed()

        // The editor goes on from the saved steps.
        openEditor()
        compose.onNodeWithContentDescription("Undo").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Rotate left").performScrollTo().performClick()
        compose.onNodeWithText("Cancel").performClick()
        waitFor(hasText("Revert to original"))
        assertEquals(edit, photo().edit)

        compose.onNodeWithText("Revert to original").performScrollTo().performClick()
        waitFor(hasText("Revert to original?"))
        compose.onNode(hasText("Revert to original") and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntilDoesNotExist(hasText("Edited"), TIMEOUT)
        assertNull(photo().edit)
        assertArrayEquals(before, original())
    }

    @Test
    fun keepsAnEditThatSomeoneElseSavedMeanwhile() {
        val edits = openPhotoOfTheService()

        openEditor()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        edits.editAsSomeoneElse("1")
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Someone else changed this photo in the meantime.", substring = true))
        assertEquals(2, edits.turnsOf("1"))
        // The user knows about the other edit now, and a failure does not lose the changes.
        edits.failsOnce = true
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("The edited picture could not be created.", substring = true))
        assertEquals(2, edits.turnsOf("1"))
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Photo 1 of 5", substring = true))
        assertEquals(1, edits.turnsOf("1"))

        openEditor()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        edits.editAsSomeoneElse("1")
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Keep theirs"))
        compose.onNodeWithText("Keep theirs").performScrollTo().performClick()
        waitFor(hasText("Photo 1 of 5", substring = true))
        assertEquals(2, edits.turnsOf("1"))
        assertEquals(3, edits.versionOf("1"))
    }

    @Test
    fun leavesTheEditorWhenTheScreenTurnedWhileSaving() {
        val edits = openPhotoOfTheService()
        openEditor()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        edits.gate = CountDownLatch(1)
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Saving…"))
        compose.activityRule.scenario.recreate()
        waitFor(hasText("Saving…"))
        edits.gate.countDown()
        waitFor(hasText("Photo 1 of 5", substring = true))

        // The next edit goes on from the saved one.
        openEditor()
        compose.onNodeWithText("Rotate right").performScrollTo().performClick()
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Photo 1 of 5", substring = true))
        assertEquals(2, edits.turnsOf("1"))
        assertEquals(2, edits.versionOf("1"))

        compose.onNodeWithContentDescription("Photo information").performClick()
        waitFor(hasText("Revert to original"))
        compose.onNodeWithText("Revert to original").performScrollTo().performClick()
        waitFor(hasText("Revert to original?"))
        edits.gate = CountDownLatch(1)
        compose.onNode(hasText("Revert to original") and hasAnyAncestor(isDialog())).performClick()
        waitFor(hasText("Saving…"))
        compose.activityRule.scenario.recreate()
        waitFor(hasText("Saving…"))
        edits.gate.countDown()
        compose.waitUntilDoesNotExist(hasText("Revert to original?"), TIMEOUT)
        assertNull(edits.turnsOf("1"))
    }

    @Test
    fun createsThePictureFromTheSteps() = runBlocking<Unit> {
        val stored = quarters(400, 300, TOP_LEFT, TOP_RIGHT, BOTTOM_LEFT, BOTTOM_RIGHT)
        val png = ByteArrayOutputStream().also { stored.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        val details = PhotoDetails("Quarters.png", "image/png", png.size.toLong(), 400, 300, emptyList())
        val size = PhotoSize(400.0, 300.0)

        // Turned to the right, the lower left quarter is at the top left.
        val turned = NO_EDIT.copy(turns = 1, brightness = 10, contrast = -20, saturation = 30)
        val picture = renderEdit(StoredFile(details, png), size, turned)
        assertEquals(300 to 400, picture.width to picture.height)
        val expected = listOf(BOTTOM_LEFT, TOP_LEFT, BOTTOM_RIGHT, TOP_RIGHT).map { turned.colors().applyTo(it) }
        assertQuarters(expected, picture.bytes)

        val cut = renderEdit(StoredFile(details, png), size, NO_EDIT.copy(crop = FaceArea(0.5, 0.0, 0.5, 1.0)))
        assertEquals(200 to 300, cut.width to cut.height)
        assertQuarters(listOf(TOP_RIGHT, TOP_RIGHT, BOTTOM_RIGHT, BOTTOM_RIGHT), cut.bytes)
    }

    @Test
    fun turnsAPhotoThatWasTakenUpright() = runBlocking<Unit> {
        // Such a camera stores the picture lying on its left side.
        val stored = quarters(300, 400, TOP_RIGHT, BOTTOM_RIGHT, TOP_LEFT, BOTTOM_LEFT)
        val file = File(app.cacheDir, "upright.jpg")
        file.outputStream().use { stored.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        ExifInterface(file).apply {
            setAttribute(ExifInterface.TAG_ORIENTATION, "${ExifInterface.ORIENTATION_ROTATE_90}")
            saveAttributes()
        }
        val bytes = file.readBytes()
        file.delete()
        val details = PhotoDetails(file.name, "image/jpeg", bytes.size.toLong(), 300, 400, emptyList())
        val picture = renderEdit(StoredFile(details, bytes), PhotoSize(400.0, 300.0), NO_EDIT.copy(turns = 2))
        assertEquals(400 to 300, picture.width to picture.height)
        assertQuarters(listOf(BOTTOM_RIGHT, BOTTOM_LEFT, TOP_RIGHT, TOP_LEFT), picture.bytes)
    }

    private fun quarters(width: Int, height: Int, vararg colors: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val paint = Paint()
        colors.forEachIndexed { index, color ->
            paint.color = color
            val left = index % 2 * width / 2f
            val top = index / 2 * height / 2f
            Canvas(bitmap).drawRect(left, top, left + width / 2f, top + height / 2f, paint)
        }
        return bitmap
    }

    /** Compares the middle of each quarter, because the file format changes colors a little. */
    private fun assertQuarters(expected: List<Int>, bytes: ByteArray) {
        val bitmap = checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
        expected.forEachIndexed { index, color ->
            val pixel = bitmap.getPixel(bitmap.width * (1 + index % 2 * 2) / 4, bitmap.height * (1 + index / 2 * 2) / 4)
            val difference = maxOf(
                abs(Color.red(pixel) - Color.red(color)),
                abs(Color.green(pixel) - Color.green(color)),
                abs(Color.blue(pixel) - Color.blue(color)),
            )
            assertTrue("Quarter $index is ${Integer.toHexString(pixel)}, not ${Integer.toHexString(color)}", difference <= 8)
        }
    }

    private fun openPhotoOfTheService(): FakeEdits {
        val edits = FakeEdits()
        app.connect(FakeSignIn(), FakeGallery(edits = edits))
        compose.activityRule.scenario.recreate()
        waitFor(hasText("Summer in Split"))
        compose.onNodeWithText("Summer in Split").performClick()
        waitFor(hasContentDescription("IMG_1.jpg"))
        openPhoto("IMG_1.jpg", "Photo 1 of 5")
        return edits
    }

    private fun openPhoto(name: String, position: String) {
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasContentDescription(name))
        compose.onNodeWithContentDescription(name).performClick()
        waitFor(hasText(position, substring = true))
    }

    private fun openEditor() {
        compose.onNodeWithContentDescription("More").performClick()
        waitFor(hasText("Edit photo"))
        compose.onNodeWithText("Edit photo").performScrollTo().performClick()
        waitFor(hasContentDescription("Crop"))
    }

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val PHOTO = "Evening walk.jpg"
        const val TIMEOUT = 10_000L
        val TOP_LEFT = Color.rgb(180, 70, 60)
        val TOP_RIGHT = Color.rgb(80, 150, 90)
        val BOTTOM_LEFT = Color.rgb(70, 90, 170)
        val BOTTOM_RIGHT = Color.rgb(200, 190, 120)
    }
}
