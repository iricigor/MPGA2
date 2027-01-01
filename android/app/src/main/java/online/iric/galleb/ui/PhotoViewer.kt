package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.node.Ref
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.ui.theme.palette

/** How long the buttons stay on a photo in full screen after the last touch. */
private const val IDLE_MILLIS = 2500L
private const val ARROW_IDLE_MILLIS = 5000L

/**
 * One photo on the whole screen. Swiping goes to the photos before and after it, and so does a slideshow by itself.
 *
 * @param album the one that a photo belongs to.
 * @param index the photo to begin with, or what takes the place of the open one when that is not among the photos any more.
 * @param onShow tells which photo the user has swiped to.
 * @param onDescribe is null when the user may not change the caption and the tags.
 * @param onEditDate is null when the user may not change the date.
 * @param favorite is null when the gallery service has no favorites.
 * @param collectionName what the photos have in common, for example a person, or null when the album tells enough.
 * @param faces the people in the photos, or null when the gallery service does not know them.
 * @param message stands above the photo.
 * @param responses what members did with a photo, or null when the gallery service does not know that.
 * @param edited tells about a photo that is edited.
 * @param current finds what is known about a photo by now. The [photos] can be older, so that they stay the same list.
 * @param isPartial whether the other photos are not known yet, as after a link to this one.
 * @param nearby loads the details of the open photo and of its neighbors.
 * @param menu more to do with the photo.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhotoViewer(
    album: (Photo) -> Album,
    photos: List<Photo>,
    index: Int,
    images: ImageLoader,
    views: ViewSettings,
    details: (photoId: String) -> Loader<PhotoDetails>,
    onShow: (Photo) -> Unit,
    onClose: () -> Unit,
    onDescribe: (() -> Unit)?,
    onEditDate: (() -> Unit)?,
    favorite: FavoriteMark?,
    privacy: String?,
    startsSlideshow: Boolean,
    collectionName: String? = null,
    faces: ViewerFaces? = null,
    message: @Composable () -> Unit = {},
    responses: (@Composable (Photo) -> Unit)? = null,
    edited: @Composable (Photo) -> Unit = {},
    current: (Photo) -> Photo = { it },
    isPartial: Boolean = false,
    nearby: NearbyDetails? = null,
    menu: @Composable ColumnScope.(close: () -> Unit) -> Unit = {},
) {
    val slideshow = rememberSaveable(saver = Slideshow.Saver) {
        Slideshow(isOn = startsSlideshow && photos.size > 1, first = photos[index].id)
    }
    val seed = if (slideshow.isOn && views.slideshowShuffle) slideshow.seed else null
    val pages = remember(photos, slideshow.first, seed) {
        if (seed == null) photos else shuffled(photos, slideshow.first, seed)
    }
    val currentOnShow by rememberUpdatedState(onShow)
    val shownId = remember { Ref<String>().apply { value = photos[index].id } }
    // In another order, or with more photos before it, the same photo is on another page.
    val known = remember { Ref<PhotoPager>() }
    val sheets = remember(pages) {
        val shown = pages.indexOfFirst { it.id == shownId.value }
        val page = if (shown >= 0) shown else pages.indexOf(photos.getOrNull(index)).coerceAtLeast(0)
        val before = known.value?.takeIf {
            if (shown >= 0) it.photos.getOrNull(page)?.id == shownId.value else it.pager.currentPage == page
        }
        (before?.also { it.photos = pages } ?: PhotoPager(pages, page)).also { known.value = it }
    }
    val pager = sheets.pager
    LaunchedEffect(sheets) {
        snapshotFlow { sheets.pager.settledPage }.collect { page -> sheets.photos.getOrNull(page)?.let(currentOnShow) }
    }

    val position = pager.currentPage.coerceIn(pages.indices)
    val photo = current(pages[position])
    SideEffect { shownId.value = photo.id }
    if (nearby != null) {
        val order = remember(pages) { pages.map { it.id } }
        val near = remember(order, position, slideshow.isOn) { pagesNear(position, order.size, slideshow.isOn).map(order::get) }
        LifecycleStartEffect(nearby, near) {
            nearby.near(near, order)
            onStopOrDispose { nearby.near(emptyList(), emptyList()) }
        }
    }
    val loaded = remember { mutableStateMapOf<String, Boolean>() }
    // An edit takes the user back to what members see.
    var originalOf by rememberSaveable { mutableStateOf("") }
    val shownVersion = "${photo.id} ${photo.editVersion}"
    val showsOriginal = originalOf == shownVersion
    var informationChoice by rememberSaveable { mutableStateOf<Boolean?>(null) }
    var isExpanded by rememberSaveable { mutableStateOf(false) }
    val isFullScreen = isExpanded || slideshow.isOn
    var hasPanelFocus by remember { mutableStateOf(false) }
    val isTyping = hasPanelFocus && WindowInsets.isImeVisible
    var fingers by remember { mutableIntStateOf(0) }
    // Counted too, as a finger can come and go before anything notices.
    var touches by remember { mutableIntStateOf(0) }
    val isPaused = slideshow.isOn && !slideshow.isPlaying
    val showsControls = staysActive(isFullScreen && !isPaused, fingers > 0, touches, IDLE_MILLIS)
    fun leaveFullScreen() = if (slideshow.isOn) slideshow.stop() else isExpanded = false
    BackHandler { if (isFullScreen) leaveFullScreen() else onClose() }
    val tagging = faces?.controller?.takeIf { it.isTagging }
    val hasArrows = pages.size > 1 && tagging == null
    var arrowsHidden by remember(hasArrows, slideshow.isOn) { mutableStateOf(false) }
    val showsArrows = hasArrows && !arrowsHidden && (showsControls || !slideshow.isPlaying)
    val arrowsActive = staysActive(hasArrows && !arrowsHidden, fingers > 0, touches, ARROW_IDLE_MILLIS)
    BackHandler(enabled = tagging != null) {
        tagging?.back()
        if (tagging?.isTagging == false) tagging.wantsFocus = FacePart.Start
    }
    if (isFullScreen) HiddenSystemBars()

    val title = stringResource(R.string.viewer)
    val edges = WindowInsets.safeDrawing
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .then(if (slideshow.isPlaying) Modifier.keepScreenOn() else Modifier)
            .semantics { paneTitle = title }
            .background(if (isFullScreen) Color.Black else palette.page)
            .windowInsetsPadding(if (isFullScreen) WindowInsets() else edges.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        fingers = event.changes.count { it.pressed }
                        if (event.type == PointerEventType.Press) touches++
                    }
                }
            },
    ) {
        val isWide = maxWidth > 720.dp
        val isLow = maxHeight < 480.dp
        // The keyboard leaves no room for both the photo and the information.
        val showsPhoto = isWide || !isTyping
        val panelHeight = maxHeight * 0.45f
        val showsInformation = !isFullScreen && (tagging != null || informationChoice ?: (maxWidth >= 1100.dp))
        // The space for the photo changes with these.
        val zoom = remember(photo.id, showsInformation, isFullScreen) { Zoom() }
        val scope = rememberCoroutineScope()
        fun goTo(page: Int) {
            zoom.reset()
            // Pages that are not on the screen cannot slide.
            val isNext = showsPhoto && abs(page - pager.targetPage) == 1
            // Android itself leaves out the animation for people who turned animations off.
            scope.launch { if (isNext) pager.animateScrollToPage(page) else pager.scrollToPage(page) }
        }
        fun step(by: Int) = goTo((pager.targetPage + by).mod(pages.size))
        // After Android removed the app from memory, a slideshow waits until the photos that follow are known again.
        if (slideshow.isPlaying && !isPartial) {
            SlideshowTimer(photo, loaded[photo.id] == true, isHeld = fingers > 0 || zoom.isActive, views.slideshowSeconds) {
                when {
                    position < pages.lastIndex -> goTo(position + 1)
                    views.slideshowRepeat -> goTo(0)
                    else -> slideshow.end(photo)
                }
            }
        }

        val main = @Composable { modifier: Modifier ->
            Column(modifier) {
                Box(Modifier.weight(1f)) {
                    Stage(
                        sheets, zoom,
                        // A finger draws while the user is tagging people.
                        isStill = fingers > 1 || tagging != null,
                        showsControls,
                        arrowsActive = arrowsActive,
                        onStep = if (showsArrows) {
                            { by ->
                                touches++
                                step(by)
                            }
                        } else null,
                        onExit = if (isFullScreen) ::leaveFullScreen else null,
                        exitLabel = stringResource(if (slideshow.isOn) R.string.exit_slideshow else R.string.exit_full_screen),
                        Modifier.fillMaxSize(),
                    ) { page ->
                        val shown = current(sheets.photos[page])
                        val variant = when {
                            page != position || !showsOriginal -> PhotoVariant.Preview
                            shown.edit == null -> PhotoVariant.Original
                            // The boxes around faces belong to the picture that members see.
                            tagging != null -> PhotoVariant.Preview
                            else -> PhotoVariant.Unedited
                        }
                        ZoomablePhoto(
                            image = shown.image(album(shown).id, variant),
                            name = shown.spokenName(),
                            images = images,
                            zoom = if (page == position) zoom else null,
                            onTap = { x ->
                                if (hasArrows && (!showsArrows || x in 1f / 3..2f / 3)) {
                                    arrowsHidden = showsArrows
                                }
                            },
                            onLoaded = { loaded[shown.id] = it },
                            overlay = faces?.controller
                                ?.takeIf { page == position && showsInformation && it.photoId == shown.id && variant != PhotoVariant.Unedited }
                                ?.let { controller -> { place, stage -> FaceLayer(controller, place, stage, faces.open()) } },
                        )
                    }
                    if (slideshow.isOn) {
                        SlideshowPanel(
                            slideshow, photo, views, showsControls,
                            onPlay = {
                                if (slideshow.hasEnded(photo)) goTo(0)
                                slideshow.play()
                            },
                            Modifier.align(Alignment.BottomCenter).windowInsetsPadding(edges),
                        )
                    }
                }
                if (!isFullScreen && !isLow && tagging == null && (isWide || !showsInformation)) {
                    if (pages.size > 1) Filmstrip(album, pages, position, images, onSelect = ::goTo)
                    // The photo keeps its size when the others follow.
                    else if (isPartial) Spacer(Modifier.height(FRAME + STRIP_MARGIN * 2))
                }
            }
        }
        val panel = @Composable { modifier: Modifier ->
            InformationPanel(
                photo, album(photo), details(photo.id), images, onDescribe, onEditDate, privacy, faces,
                onStep = if (pages.size > 1) ::step else null,
                responses, edited,
                modifier.onFocusChanged { hasPanelFocus = it.hasFocus },
            )
        }
        Column(Modifier.fillMaxSize()) {
            if (!isFullScreen && !(isTyping && isLow)) {
                val place = album(photo)
                val startSlideshow = if (pages.size > 1 || isPartial) ({ slideshow.start(photo) }) else null
                // Otherwise little of the name would be left.
                val hasRoom = this@BoxWithConstraints.maxWidth >= 480.dp
                Bar(
                    photo.name,
                    joinFacts(
                        if (isPartial) null else stringResource(R.string.viewer_position, position + 1, pages.size),
                        collectionName,
                        if (photo.id == place.details?.coverPhotoId) stringResource(R.string.album_cover) else place.title,
                    ),
                    favorite,
                    showsInformation,
                    onInformation = { informationChoice = !showsInformation },
                    onSlideshow = startSlideshow.takeIf { hasRoom },
                    canStart = !isPartial,
                    onFullScreen = { isExpanded = true },
                    onClose = { if (tagging == null || tagging.release()) onClose() },
                    showsActions = tagging == null,
                ) { close ->
                    if (startSlideshow != null && !hasRoom) {
                        MenuAction(stringResource(R.string.slideshow), enabled = !isPartial) {
                            close()
                            startSlideshow()
                        }
                    }
                    val shrunk = if (photo.edit == null) R.string.view_preview else R.string.view_edited
                    MenuAction(stringResource(if (showsOriginal) shrunk else R.string.view_original), enabled = photo.hasDetails) {
                        close()
                        originalOf = if (showsOriginal) "" else shownVersion
                    }
                    menu(close)
                }
                message()
            }
            val aboveBottomEdge = Modifier.windowInsetsPadding(edges.only(WindowInsetsSides.Bottom))
            if (isWide) {
                Row(Modifier.weight(1f)) {
                    main(Modifier.weight(1f).then(if (isFullScreen) Modifier else aboveBottomEdge))
                    if (showsInformation) panel(Modifier.width(320.dp).fillMaxHeight())
                }
            } else {
                if (showsPhoto) main(Modifier.weight(1f).then(if (isFullScreen || showsInformation) Modifier else aboveBottomEdge))
                if (showsInformation) {
                    panel(Modifier.fillMaxWidth().then(if (isTyping) Modifier.weight(1f) else Modifier.heightIn(max = panelHeight)))
                }
            }
        }
    }
}

/**
 * The pages and their [photos]. The pager is drawn once more after the album has changed, before another one takes its place.
 * So it may only ever know the number of the photos that it shows.
 */
private class PhotoPager(photos: List<Photo>, page: Int) {
    var photos by mutableStateOf(photos)
    val pager = PagerState(page) { this.photos.size }
}

/** The pages whose details are needed first: the open one and its neighbors, or what a slideshow shows next. */
fun pagesNear(position: Int, count: Int, isSlideshow: Boolean): List<Int> {
    val steps = if (isSlideshow) 0..2 else (0..5).flatMap { listOf(it, -it) }
    return steps.map { (position + it).mod(count) }.distinct()
}

/** Keeps controls active through a touch and for [timeout] afterwards. */
@Composable
private fun staysActive(canIdle: Boolean, isTouched: Boolean, touches: Int, timeout: Long): Boolean {
    var isIdle by remember { mutableStateOf(false) }
    val usesKeys = LocalInputModeManager.current.inputMode == InputMode.Keyboard
    // Longer, or forever, for people who need more time or a screen reader.
    val patience = LocalAccessibilityManager.current
        ?.calculateRecommendedTimeoutMillis(timeout, containsControls = true) ?: timeout
    LaunchedEffect(canIdle, isTouched, touches, usesKeys, patience) {
        isIdle = false
        if (canIdle && !isTouched && !usesKeys) {
            delay(patience)
            isIdle = true
        }
    }
    return !isIdle
}

/** Hides the bars of Android. Swiping from the edge brings them back for a moment. */
@Composable
private fun HiddenSystemBars() {
    val window = LocalActivity.current?.window ?: return
    DisposableEffect(window) {
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { bars.show(WindowInsetsCompat.Type.systemBars()) }
    }
}

/** @param canStart whether a slideshow can start by now. */
@Composable
private fun Bar(
    name: String,
    facts: String,
    favorite: FavoriteMark?,
    showsInformation: Boolean,
    onInformation: () -> Unit,
    onSlideshow: (() -> Unit)?,
    canStart: Boolean,
    onFullScreen: () -> Unit,
    onClose: () -> Unit,
    showsActions: Boolean,
    menu: @Composable ColumnScope.(close: () -> Unit) -> Unit,
) {
    var isMenuOpen by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(R.drawable.arrow_back, stringResource(R.string.close), onClose)
        Column(Modifier.weight(1f).padding(horizontal = 4.dp).semantics(mergeDescendants = true) { }.announced()) {
            Text(name, fontWeight = FontWeight.SemiBold, overflow = TextOverflow.Ellipsis, maxLines = 1)
            Text(facts, color = palette.muted, fontSize = 14.4.sp, overflow = TextOverflow.Ellipsis, maxLines = 1)
        }
        if (!showsActions) return@Row
        if (favorite != null) {
            IconAction(
                if (favorite.isOn) R.drawable.star_filled else R.drawable.star,
                stringResource(if (favorite.isOn) R.string.remove_favorite else R.string.add_favorite),
                { favorite.onChange?.invoke(!favorite.isOn) },
                enabled = favorite.onChange != null,
            )
        }
        IconAction(
            R.drawable.info,
            stringResource(R.string.properties),
            onInformation,
            Modifier
                .semantics { selected = showsInformation }
                .background(if (showsInformation) palette.subtle else Color.Transparent, CircleShape),
        )
        if (onSlideshow != null) IconAction(R.drawable.slideshow, stringResource(R.string.slideshow), onSlideshow, enabled = canStart)
        IconAction(R.drawable.expand, stringResource(R.string.full_screen), onFullScreen)
        Box {
            IconAction(R.drawable.more, stringResource(R.string.viewer_more), { isMenuOpen = true })
            DropdownMenu(isMenuOpen, { isMenuOpen = false }, containerColor = palette.surface) { menu { isMenuOpen = false } }
        }
    }
}

@Composable
fun MenuAction(text: String, enabled: Boolean = true, onClick: () -> Unit) =
    DropdownMenuItem({ Text(text) }, onClick, enabled = enabled)

/**
 * The pages with the photos, and the buttons on them.
 *
 * @param isStill whether the pages stay in place, because fingers do something else.
 * @param onStep is null when there are no buttons for the photos before and after this one.
 * @param onExit is null outside of full screen.
 * @param exitLabel tells what [onExit] leaves.
 */
@Composable
private fun Stage(
    sheets: PhotoPager,
    zoom: Zoom,
    isStill: Boolean,
    showsControls: Boolean,
    arrowsActive: Boolean,
    onStep: ((Int) -> Unit)?,
    onExit: (() -> Unit)?,
    exitLabel: String,
    modifier: Modifier,
    page: @Composable (Int) -> Unit,
) {
    Box(modifier) {
        HorizontalPager(
            sheets.pager,
            Modifier.fillMaxSize(),
            beyondViewportPageCount = 1,
            // One finger moves an enlarged photo, and two fingers enlarge it.
            userScrollEnabled = !zoom.isActive && !isStill,
            key = { sheets.photos[it].id },
        ) { page(it) }
        // In full screen the photo lies under the camera cutout, but the buttons do not.
        val inside = if (onExit == null) Modifier else Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
        if (onStep != null) {
            val opacity by animateFloatAsState(if (arrowsActive) 1f else 0.3f)
            Box(Modifier.fillMaxSize().then(inside).alpha(opacity)) {
                StepButton(R.drawable.chevron_left, stringResource(R.string.previous_photo), { onStep(-1) }, Modifier.align(Alignment.CenterStart))
                StepButton(R.drawable.chevron_right, stringResource(R.string.next_photo), { onStep(1) }, Modifier.align(Alignment.CenterEnd))
            }
        }
        AnimatedVisibility(showsControls, Modifier.fillMaxSize().then(inside), enter = fadeIn(), exit = fadeOut()) {
            Box(Modifier.fillMaxSize()) {
                if (onExit != null) {
                    TextButton(
                        onExit,
                        Modifier.align(Alignment.TopEnd).padding(12.dp).heightIn(min = 48.dp),
                        shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.textButtonColors(photoOverlay, Color.White),
                    ) {
                        AppSymbol(R.drawable.shrink, size = 20.dp)
                        Text(exitLabel, Modifier.padding(start = 8.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun StepButton(@DrawableRes icon: Int, description: String, onClick: () -> Unit, modifier: Modifier) {
    IconButton(
        onClick,
        modifier.padding(horizontal = 12.dp).size(48.dp),
        colors = IconButtonDefaults.iconButtonColors(photoOverlay, Color.White),
    ) { AppSymbol(icon, description) }
}

private val FRAME = 56.dp
private val STRIP_MARGIN = 10.dp

/** The photos around the one that is shown, which stays in the middle. */
@Composable
private fun Filmstrip(
    album: (Photo) -> Album,
    photos: List<Photo>,
    position: Int,
    images: ImageLoader,
    onSelect: (Int) -> Unit,
) {
    val strip = rememberLazyListState(position)
    // Not for every change of the photos, which would pull the strip back while somebody scrolls in it.
    LaunchedEffect(position, photos[position].id) { strip.animateScrollToItem(position) }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        LazyRow(
            Modifier.fillMaxWidth(),
            strip,
            PaddingValues(horizontal = (maxWidth - FRAME) / 2, vertical = STRIP_MARGIN),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            itemsIndexed(photos, key = { _, photo -> photo.id }) { index, photo ->
                val isShown = index == position
                val description = stringResource(R.string.viewer_position, index + 1, photos.size)
                Thumbnail(
                    photo.image(album(photo).id, PhotoVariant.Thumbnail),
                    images,
                    Modifier
                        .size(FRAME)
                        .then(if (isShown) Modifier.border(3.dp, palette.accent, RoundedCornerShape(3.dp)).padding(3.dp) else Modifier.alpha(0.65f))
                        .clip(RoundedCornerShape(3.dp))
                        .selectable(isShown, role = Role.Button) { onSelect(index) }
                        .semantics { contentDescription = description },
                )
            }
        }
    }
}

@Composable
private fun InformationPanel(
    photo: Photo,
    album: Album,
    loader: Loader<PhotoDetails>,
    images: ImageLoader,
    onDescribe: (() -> Unit)?,
    onEditDate: (() -> Unit)?,
    privacy: String?,
    faces: ViewerFaces?,
    onStep: ((Int) -> Unit)?,
    responses: (@Composable (Photo) -> Unit)?,
    edited: @Composable (Photo) -> Unit,
    modifier: Modifier,
) {
    val load by loader.state.collectAsStateWithLifecycle()
    LaunchedEffect(loader) { if (loader.state.value.data == null) loader.refresh() }
    val canTag = faces?.canTagAll ?: (photo.description?.canEdit == true)
    if (faces != null) {
        LaunchedEffect(faces.controller, photo.id, canTag, photo.editVersion) {
            faces.controller.show(photo.id, canTag, photo.editVersion)
        }
        // An answer is about the photo that it was given for.
        DisposableEffect(faces.recognition, photo.id) {
            onDispose { faces.recognition?.clear() }
        }
        LaunchedEffect(faces.recognition, photo.id, canTag, photo.editVersion) {
            if (canTag) faces.recognition?.known?.visit(photo.id, photo.editVersion)
        }
    }
    val isTagging = faces?.controller?.isTagging == true
    SelectionContainer(modifier.background(palette.surface).windowInsetsPadding(WindowInsets.ime.only(WindowInsetsSides.Bottom))) {
        Column(
            Modifier
                .verticalScroll(key(isTagging) { rememberScrollState() })
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (faces != null && isTagging) {
                FaceEditor(faces, onStep)
                return@Column
            }
            photo.description?.let { DescriptionSection(it, onDescribe) }
            if (faces != null) FacesOverview(faces)
            if (photo.edit != null) edited(photo)
            Heading(stringResource(R.string.properties), 17.6.sp)
            val date = album.details?.let { photoDate(photo, it) }
            Column {
                val resources = LocalResources.current
                Text(date?.let { resources.formatDate(it.value) } ?: stringResource(R.string.date_none), fontWeight = FontWeight.SemiBold)
                if (date != null) MutedText(resources.sourceLabel(date.source))
            }
            if (onEditDate != null) ActionButton(stringResource(R.string.edit_date), onEditDate)
            UploadFacts(photo, images)
            val facts = load.data
            val problem = load.problem
            if (facts != null) {
                Property(stringResource(R.string.property_name), facts.name)
                Property(stringResource(R.string.property_type), facts.contentType)
                Property(stringResource(R.string.property_size), fileSize(facts.size))
                Property(
                    stringResource(R.string.property_dimensions),
                    stringResource(R.string.dimensions, facts.width, facts.height),
                )
                facts.properties.forEach { (label, value) -> Property(label, value) }
            } else if (problem != null) {
                Text(problem.text(), Modifier.announced(), color = palette.error.text)
                ToolButton(stringResource(R.string.retry), onClick = { loader.refresh() })
            } else {
                Text(stringResource(R.string.properties_loading), Modifier.announced())
            }
            if (privacy != null) MutedText(privacy)
            responses?.invoke(photo)
        }
    }
}

@Composable
fun Property(label: String, value: String) = Property(label) { Text(value) }

@Composable
fun Property(label: String, value: @Composable () -> Unit) {
    Column {
        Text(label, color = palette.muted, fontSize = 13.6.sp)
        value()
    }
}