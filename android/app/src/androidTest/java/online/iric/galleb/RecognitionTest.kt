package online.iric.galleb

import android.Manifest
import android.content.Context
import android.os.Build
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.ui.ViewSettings
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Recognition in the demo, with invented faces. DeviceRecognitionTest looks at real pictures. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class RecognitionTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        // Otherwise Android covers the app with a question when the scan starts.
        if (Build.VERSION.SDK_INT >= 33) {
            instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        val faces = FakeFaceReading(
            // The demo knows Victoria in the first photo already.
            listOf(faceOf(VICTORIA, FaceArea(0.09, 0.47, 0.085, 0.23)), faceOf(REX, RIGHT)),
            listOf(faceOf(VICTORIA, LEFT), faceOf(REX, RIGHT)),
            listOf(faceOf(VICTORIA, LEFT)),
            listOf(faceOf(REX, RIGHT), faceOf(ELLIE, LEFT)),
        )
        app.connect(FakeSignIn(AuthStatus.SignedOut), FakeGallery(), faces = faces)
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun scansNamesConfirmsRejectsAndForgets() {
        signIn()
        openAlbum()
        choose("Faces")
        waitFor(hasText("Set up face recognition"))
        compose.onNodeWithText("Set up face recognition").performScrollTo().performClick()
        waitFor(hasText("Where it happens"))
        inDialog(hasText("Turn on")).performClick()

        waitFor(hasText("Scan photos"))
        scrollTo(hasText("Scan photos")).performClick()
        waitFor(hasText("photos are not sent to a recognition service", substring = true))
        inDialog(hasText(" and scan", substring = true)).performClick()
        waitFor(hasText("Face scan complete."))
        waitFor(hasText("7 faces found in 8 photos."))
        inDialog(hasText("Close")).performClick()
        waitFor(hasText("All photos are scanned for faces."))

        // A guess is not a name.
        scrollTo(hasText("Victoria") and hasText("1 photo"))
        scrollTo(hasContentDescription("Victoria?, 2 photos"))
        scrollTo(hasText("Seen in one photo (1)"))

        // Naming a group, without one of its faces.
        scrollTo(hasContentDescription("Add a name to person 1, 3 photos")).performClick()
        waitFor(hasText("Who is this?"))
        inDialog(hasText("Save")).performClick()
        waitFor(hasText("Enter a name."))
        inDialog(hasSetTextAction()).performTextInput("Rex")
        scrollInDialog(hasContentDescription("Face in Ellie.webp")).performClick()
        scrollInDialog(hasText("2 of 3 faces selected"))
        inDialog(hasText("Save")).performClick()
        scrollTo(hasText("Rex") and hasText("2 photos"))

        // The one that was left out looks like Rex. Once the user says no, it is somebody without a name.
        scrollTo(hasContentDescription("Rex?, 1 photo")).performClick()
        waitFor(hasText("Is this Rex?"))
        inDialog(hasText("Not Rex")).performClick()
        compose.waitUntilDoesNotExist(hasContentDescription("Rex?, 1 photo"), TIMEOUT)
        scrollTo(hasText("Seen in one photo (2)"))

        // One guess is confirmed in the photo, where Victoria has no name yet.
        choose("Photos")
        scrollTo(hasContentDescription("Phil and Jay.webp")).performClick()
        waitFor(hasText("Photo 2 of 8", substring = true))
        if (compose.onAllNodes(hasText("People in this photo")).fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithContentDescription("Photo information").performClick()
        }
        waitFor(hasText("Suggestions for this photo"))
        assertEquals(listOf("Rex"), namesIn("Phil and Jay.webp"))
        compose.onNodeWithContentDescription("Yes, this is Victoria").performScrollTo().performClick()
        waitFor(hasText("Victoria added."))
        assertEquals(listOf("Rex", "Victoria"), namesIn("Phil and Jay.webp"))
        compose.onNodeWithContentDescription("Close").performClick()
        compose.waitUntilDoesNotExist(hasContentDescription("Close"), TIMEOUT)

        // The other one is confirmed next to the people.
        choose("Faces")
        scrollTo(hasText("Victoria") and hasText("2 photos"))
        scrollTo(hasContentDescription("Victoria?, 1 photo")).performClick()
        waitFor(hasText("Is this Victoria?"))
        inDialog(hasText("Confirm")).performClick()
        scrollTo(hasText("Victoria") and hasText("3 photos"))
        compose.waitUntilDoesNotExist(hasText("Suggestions"), TIMEOUT)

        // Turning it off takes the guesses and keeps the names.
        choose("Details")
        scrollTo(hasText("Turn off face recognition")).performClick()
        waitFor(hasText("Turn off and delete"))
        inDialog(hasText("Turn off and delete")).performClick()
        compose.waitUntilDoesNotExist(isDialog(), TIMEOUT)
        choose("Faces")
        scrollTo(hasText("Victoria") and hasText("3 photos"))
        scrollTo(hasText("Rex") and hasText("2 photos"))
        compose.waitUntilDoesNotExist(hasText("Seen in one photo", substring = true), TIMEOUT)
    }

    @Test
    fun findsPeopleOfAnotherAlbum() {
        signIn()
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        fun scan(album: String, vararg names: String?) = runBlocking {
            val id = demo.albumListing().items.single { it.title == album }.id
            val photo = demo.photos(id).last().id
            demo.recognition.switch(id, true)
            demo.recognition.save(id, photo, listOf(faceOf(REX, RIGHT), faceOf(ELLIE, LEFT)))
            val faces = demo.recognition.read(id).photos.single().faces.sortedByDescending { it.area!!.x }
            names.zip(faces) { name, face -> if (name != null) demo.recognition.name(id, name, listOf(FaceKey(photo, face.id))) }
            id
        }
        scan("Autumn in Šarac", "Mr Rex", "Ellie")
        val here = scan(ALBUM, "Rex", null)
        // The list of albums tells where recognition is on, and is read again when the user returns to it.
        openAlbum("Autumn in Šarac")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        waitFor(hasText(ALBUM))
        openAlbum()
        choose("Faces")

        scrollTo(hasText("Are Rex and Mr Rex the same person?"))
        scrollTo(hasText("Their faces look similar."))
        scrollTo(hasContentDescription("Yes, “Rex” and “Mr Rex” are the same person")).performClick()
        compose.waitUntilDoesNotExist(hasText("Same person?"), TIMEOUT)

        scrollTo(hasContentDescription("Ellie? from Autumn in Šarac, 1 photo")).performClick()
        waitFor(hasText("is from your album “Autumn in Šarac”", substring = true))
        inDialog(hasText("Confirm")).performClick()
        scrollTo(hasText("Ellie") and hasText("1 photo"))
        val connected = runBlocking {
            demo.faces.people(here).associate { it.name to demo.faces.person(here, it.id).connected?.people?.size }
        }
        assertEquals(listOf(2, 2), listOf(connected["Rex"], connected["Ellie"]))
    }

    private fun namesIn(photo: String): List<String> = runBlocking {
        val demo = checkNotNull(app.services.signIn.state.value.demo)
        val album = demo.albumListing().items.single { it.title == ALBUM }.id
        val id = demo.photos(album).single { it.name == photo }.id
        demo.faces.tags(album, id).map { it.person.name }.sorted()
    }

    private fun signIn() {
        waitFor(hasText("Continue as demo admin"))
        compose.onNodeWithText("Continue as demo admin").performScrollTo().performClick()
        waitFor(hasText("Sample weekend"))
    }

    private fun openAlbum(title: String = ALBUM) {
        scrollTo(hasText(title)).performClick()
        waitFor(hasText("Slideshow"))
    }

    private fun choose(tab: String) {
        // After a photo was open, the list is scrolled to it and the tabs are out of reach.
        waitFor(hasScrollToIndexAction())
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        waitFor(hasText(tab) and isTab)
        scrollTo(hasText(tab) and isTab).performScrollTo().performClick()
    }

    /** On a small screen, much of the album lies below the visible part, where the list does not build it. */
    private fun scrollTo(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(TIMEOUT) {
            runCatching { compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher) }.isSuccess
        }
        return compose.onNode(matcher)
    }

    private fun scrollInDialog(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        inDialog(hasScrollToIndexAction()).performScrollToNode(matcher)
        return inDialog(matcher)
    }

    private fun inDialog(matcher: SemanticsMatcher) = compose.onNode(matcher and hasAnyAncestor(isDialog()))

    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private companion object {
        const val TIMEOUT = 15_000L
        const val ALBUM = "Sprite Fright"
        const val VICTORIA = 0
        const val REX = 1
        const val ELLIE = 2
        val LEFT = FaceArea(0.1, 0.2, 0.2, 0.3)
        val RIGHT = FaceArea(0.6, 0.2, 0.2, 0.3)
        val isTab = SemanticsMatcher("is a tab") { it.config.getOrNull(SemanticsProperties.Role) == Role.Tab }
    }
}
