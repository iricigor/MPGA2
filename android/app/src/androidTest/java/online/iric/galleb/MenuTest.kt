package online.iric.galleb

import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import coil3.ImageLoader
import java.time.LocalDate
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Role
import online.iric.galleb.ui.GalleryMenu
import online.iric.galleb.ui.MenuActions
import online.iric.galleb.ui.MenuPlace
import online.iric.galleb.ui.MonthCount
import online.iric.galleb.ui.OpenAlbum
import online.iric.galleb.ui.ShownMonth
import online.iric.galleb.ui.ViewSettings
import online.iric.galleb.ui.theme.Appearance
import online.iric.galleb.ui.theme.GallebTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The menu on its own, in the size of different phones. */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class MenuTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as TestApplication

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(), FakeGallery())
    }

    /** Like that of the drawer around the menu. */
    private val focus = FocusRequester()

    private var open by mutableStateOf<OpenAlbum?>(null)
    private var month by mutableStateOf<ShownMonth?>(null)

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun scrollsOnlyWhatIsInASection() {
        show(albums(40))
        val others = listOf("Search", "Calendar", "Timeline", "Your albums", "Storage", "Log out")
        val before = others.map(::top)
        compose.onNodeWithText("Album 40").assertDoesNotExist()
        compose.menuItem("Album 40").assertIsDisplayed()
        others.forEach { compose.onNodeWithText(it).assertIsDisplayed() }
        assertEquals(before, others.map(::top))
    }

    @Test
    fun givesTheRoomOfAShortSectionToTheOther() {
        show(albums(2), OpenAlbum("album-1", months(24)))
        val short = top("Storage") - top("Your albums")
        val long = top("Your albums") - top("Timeline")
        compose.onNodeWithText("Album 2").assertIsDisplayed()
        assertTrue("$short $long", short < 180.dp && long > short)
    }

    @Test
    fun foldsSectionsAndRemembersThat() {
        show(albums(3))
        val title = compose.onNodeWithText("Your albums")
        title.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        compose.onNodeWithText("Album 2").assertIsDisplayed()
        title.performSemanticsAction(SemanticsActions.Collapse)
        compose.onNodeWithText("Album 2").assertDoesNotExist()
        title.assertIsDisplayed()
        assertFalse(ViewSettings(app).menuAlbums)
        assertTrue(ViewSettings(app).menuTimeline)

        show(albums(3))
        compose.onNodeWithText("Album 2").assertDoesNotExist()
        compose.onNodeWithText("Your albums").performClick()
        compose.onNodeWithText("Album 2").assertIsDisplayed()
    }

    @Test
    fun opensAtTheCurrentAlbumAndMonth() {
        show(albums(40), OpenAlbum("album-30", months(24)), ShownMonth("2025-03"))
        compose.onNodeWithText("Album 30").assertIsDisplayed().assertIsSelected()
        compose.onNodeWithText("March").assertIsDisplayed().assertIsSelected()
    }

    @Test
    fun goesToAnAlbumThatOpensLater() {
        show(albums(40), hasSearch = false)
        compose.onNodeWithText("Album 30").assertDoesNotExist()
        compose.runOnIdle {
            open = OpenAlbum("album-30", months(24))
            month = ShownMonth("2025-03")
        }
        compose.onNodeWithText("Album 30").assertIsDisplayed().assertIsSelected()
        compose.onNodeWithText("March").assertIsDisplayed().assertIsSelected()
    }

    @Test
    fun scrollsAsAWholeWhenThereIsLittleRoom() {
        show(albums(40), height = 320.dp)
        assertReachable()
    }

    @Test
    fun scrollsAsAWholeWithLargeText() {
        show(albums(40), fontScale = 2f)
        assertReachable()
    }

    private fun assertReachable() {
        assertEquals(1, compose.onAllNodes(hasScrollToIndexAction()).fetchSemanticsNodes().size)
        listOf("Search", "Calendar", "Timeline", "Album 40", "Storage", "Log out").forEach { compose.menuItem(it).assertIsDisplayed() }
    }

    @After
    fun returnToTouch() = InstrumentationRegistry.getInstrumentation().setInTouchMode(true)

    @Test
    fun worksWithAKeyboard() {
        // Buttons take the focus only outside touch mode.
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        show(albums(3))
        val title = compose.onNodeWithText("Your albums")
        title.performSemanticsAction(SemanticsActions.RequestFocus)
        title.assertIsFocused()
        title.performKeyInput { pressKey(Key.Enter) }
        compose.onNodeWithText("Album 1").assertDoesNotExist()
        title.performKeyInput { pressKey(Key.Enter) }
        compose.onNodeWithText("Album 1").assertIsDisplayed()
        // The menu is measured with a copy that is never shown, which must not take the focus.
        repeat(20) {
            compose.onRoot().performKeyInput { pressKey(Key.Tab) }
            compose.onNode(isFocused()).assertIsDisplayed()
        }
    }

    @Test
    fun opensWithoutTheKeyboard() {
        show(albums(40), hasSearch = false)
        compose.runOnIdle { focus.requestFocus() }
        val filter = compose.onNodeWithContentDescription("Filter albums")
        filter.assertIsDisplayed().assertIsNotFocused()
        filter.performClick().assertIsFocused()
        filter.performTextInput("12")
        compose.onNodeWithText("Album 12").assertIsDisplayed()
        compose.onNodeWithText("Album 01").assertDoesNotExist()
    }

    private fun top(text: String): Dp = compose.onNodeWithText(text).getUnclippedBoundsInRoot().top

    private fun albums(count: Int) = (1..count).map { number ->
        val date = LocalDate.of(2026, 12, 1).minusMonths(number.toLong())
        val title = "Album ${number.toString().padStart(if (count < 10) 1 else 2, '0')}"
        Album("album-$number", title, AlbumDetails(Role.Reader, "", "", date, number, coverPhotoId = null))
    }

    private fun months(count: Int) = (0 until count).map {
        MonthCount(LocalDate.of(2024, 1, 1).plusMonths(it.toLong()).toString().take(7), 1)
    }

    private fun show(
        albums: List<Album>,
        open: OpenAlbum? = null,
        month: ShownMonth? = null,
        height: Dp = 800.dp,
        fontScale: Float = 1f,
        hasSearch: Boolean = true,
    ) {
        val actions = MenuActions({}.takeIf { hasSearch }, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {})
        this.open = open
        this.month = month
        compose.activityRule.scenario.onActivity { activity ->
            val views = ViewSettings(activity)
            val images = ImageLoader(activity)
            activity.setContent {
                GallebTheme(Appearance.Light) {
                    CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                        Box(Modifier.size(300.dp, height).focusRequester(focus)) {
                            val place = if (this@MenuTest.open == null) MenuPlace.Albums else MenuPlace.Album
                            GalleryMenu(albums, place, this@MenuTest.open, this@MenuTest.month, views, images, actions)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }
}
