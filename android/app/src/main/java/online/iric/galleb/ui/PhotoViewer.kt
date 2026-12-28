package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.ui.theme.palette

/** How long the buttons stay on a photo in full screen after the last touch. */
private const val IDLE_MILLIS = 2500L

/** Lies on photos of any color, with white on it. */
private val overlay = Color(0xA6141414)

/**
 * One photo on the whole screen. Swiping goes to the photos before and after it.
 *
 * @param index the photo to begin with.
 * @param onShow tells which photo the user has swiped to.
 * @param onEditDate is null when the user may not change the date.
 * @param message stands above the photo.
 * @param responses what members did with a photo, or null when the gallery service does not know that.
 * @param menu more to do with the photo.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhotoViewer(
    album: Album,
    photos: List<Photo>,
    index: Int,
    images: ImageLoader,
    details: (photoId: String) -> Loader<PhotoDetails>,
    onShow: (Photo) -> Unit,
    onClose: () -> Unit,
    onEditDate: (() -> Unit)?,
    privacy: String?,
    message: @Composable () -> Unit = {},
    responses: (@Composable (Photo) -> Unit)? = null,
    menu: @Composable ColumnScope.(close: () -> Unit) -> Unit = {},
) {
    val currentPhotos by rememberUpdatedState(photos)
    val currentOnShow by rememberUpdatedState(onShow)
    val pager = remember { PagerState(index) { currentPhotos.size } }
    LaunchedEffect(pager) {
        snapshotFlow { pager.settledPage }.collect { page -> currentPhotos.getOrNull(page)?.let(currentOnShow) }
    }

    val position = pager.currentPage.coerceIn(photos.indices)
    val photo = photos[position]
    var showsOriginal by rememberSaveable(photo.id) { mutableStateOf(false) }
    var informationChoice by rememberSaveable { mutableStateOf<Boolean?>(null) }
    var isFullScreen by rememberSaveable { mutableStateOf(false) }
    var hasPanelFocus by remember { mutableStateOf(false) }
    val isTyping = hasPanelFocus && WindowInsets.isImeVisible
    var fingers by remember { mutableIntStateOf(0) }
    // Counted too, as a finger can come and go before anything notices.
    var touches by remember { mutableIntStateOf(0) }
    val showsControls = showsControls(isFullScreen, isTouched = fingers > 0, touches)
    BackHandler { if (isFullScreen) isFullScreen = false else onClose() }
    if (isFullScreen) HiddenSystemBars()

    val title = stringResource(R.string.viewer)
    val edges = WindowInsets.safeDrawing
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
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
        val panelHeight = maxHeight * 0.45f
        val showsInformation = !isFullScreen && informationChoice ?: (maxWidth >= 1100.dp)
        // The space for the photo changes with these.
        val zoom = remember(photo.id, showsInformation, isFullScreen) { Zoom() }
        val scope = rememberCoroutineScope()
        fun goTo(page: Int) {
            zoom.reset()
            val isNext = abs(page - pager.targetPage) == 1
            scope.launch { if (isNext) pager.animateScrollToPage(page) else pager.scrollToPage(page) }
        }

        val main = @Composable { modifier: Modifier ->
            Column(modifier) {
                Stage(
                    photos, pager, zoom,
                    isStill = fingers > 1,
                    showsControls,
                    onStep = { goTo((pager.targetPage + it).mod(photos.size)) },
                    onExit = if (isFullScreen) ({ isFullScreen = false }) else null,
                    Modifier.weight(1f),
                ) { page ->
                    val variant = if (page == position && showsOriginal) PhotoVariant.Original else PhotoVariant.Preview
                    ZoomablePhoto(
                        image = PhotoImage(album.id, photos[page].id, variant),
                        name = photos[page].name,
                        images = images,
                        zoom = if (page == position) zoom else null,
                    )
                }
                if (photos.size > 1 && !isFullScreen && !isLow && (isWide || !showsInformation)) {
                    Filmstrip(album.id, photos, position, images, onSelect = ::goTo)
                }
            }
        }
        val panel = @Composable { modifier: Modifier ->
            InformationPanel(
                photo, album, details(photo.id), images, onEditDate, privacy, responses,
                modifier.onFocusChanged { hasPanelFocus = it.hasFocus },
            )
        }
        Column(Modifier.fillMaxSize()) {
            if (!isFullScreen && !(isTyping && isLow)) {
                Bar(
                    photo.name,
                    joinFacts(
                        stringResource(R.string.viewer_position, position + 1, photos.size),
                        if (photo.id == album.details?.coverPhotoId) stringResource(R.string.album_cover) else album.title,
                    ),
                    showsInformation,
                    onInformation = { informationChoice = !showsInformation },
                    onFullScreen = { isFullScreen = true },
                    onClose,
                ) { close ->
                    MenuAction(stringResource(if (showsOriginal) R.string.view_preview else R.string.view_original)) {
                        close()
                        showsOriginal = !showsOriginal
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
                // The keyboard leaves no room for both.
                if (!isTyping) main(Modifier.weight(1f).then(if (isFullScreen || showsInformation) Modifier else aboveBottomEdge))
                if (showsInformation) {
                    panel(Modifier.fillMaxWidth().then(if (isTyping) Modifier.weight(1f) else Modifier.heightIn(max = panelHeight)))
                }
            }
        }
    }
}

/** Whether to show the buttons on the photo. In full screen they leave it alone after a while. */
@Composable
private fun showsControls(isFullScreen: Boolean, isTouched: Boolean, touches: Int): Boolean {
    var isIdle by remember { mutableStateOf(false) }
    val usesKeys = LocalInputModeManager.current.inputMode == InputMode.Keyboard
    // Longer, or forever, for people who need more time or a screen reader.
    val patience = LocalAccessibilityManager.current
        ?.calculateRecommendedTimeoutMillis(IDLE_MILLIS, containsControls = true) ?: IDLE_MILLIS
    LaunchedEffect(isFullScreen, isTouched, touches, usesKeys) {
        isIdle = false
        if (isFullScreen && !isTouched && !usesKeys) {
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

@Composable
private fun Bar(
    name: String,
    facts: String,
    showsInformation: Boolean,
    onInformation: () -> Unit,
    onFullScreen: () -> Unit,
    onClose: () -> Unit,
    menu: @Composable ColumnScope.(close: () -> Unit) -> Unit,
) {
    var isMenuOpen by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconAction(R.drawable.arrow_back, stringResource(R.string.close), onClose)
        Column(Modifier.weight(1f).padding(horizontal = 4.dp).semantics(mergeDescendants = true) { }.announced()) {
            Text(name, fontWeight = FontWeight.SemiBold, overflow = TextOverflow.Ellipsis, maxLines = 1)
            Text(facts, color = palette.muted, fontSize = 14.4.sp, overflow = TextOverflow.Ellipsis, maxLines = 1)
        }
        IconAction(
            R.drawable.info,
            stringResource(R.string.properties),
            onInformation,
            Modifier
                .semantics { selected = showsInformation }
                .background(if (showsInformation) palette.subtle else Color.Transparent, CircleShape),
        )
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
 * @param isStill whether the pages stay in place, because two fingers enlarge the photo.
 * @param onExit is null outside of full screen.
 */
@Composable
private fun Stage(
    photos: List<Photo>,
    pager: PagerState,
    zoom: Zoom,
    isStill: Boolean,
    showsControls: Boolean,
    onStep: (Int) -> Unit,
    onExit: (() -> Unit)?,
    modifier: Modifier,
    page: @Composable (Int) -> Unit,
) {
    Box(modifier) {
        HorizontalPager(
            pager,
            Modifier.fillMaxSize(),
            beyondViewportPageCount = 1,
            // One finger moves an enlarged photo, and two fingers enlarge it.
            userScrollEnabled = !zoom.isActive && !isStill,
            key = { photos[it].id },
        ) { page(it) }
        // In full screen the photo lies under the camera cutout, but the buttons do not.
        val inside = if (onExit == null) Modifier else Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
        AnimatedVisibility(showsControls, Modifier.fillMaxSize().then(inside), enter = fadeIn(), exit = fadeOut()) {
            Box(Modifier.fillMaxSize()) {
                if (photos.size > 1) {
                    StepButton(R.drawable.chevron_left, stringResource(R.string.previous_photo), { onStep(-1) }, Modifier.align(Alignment.CenterStart))
                    StepButton(R.drawable.chevron_right, stringResource(R.string.next_photo), { onStep(1) }, Modifier.align(Alignment.CenterEnd))
                }
                if (onExit != null) {
                    TextButton(
                        onExit,
                        Modifier.align(Alignment.TopEnd).padding(12.dp).heightIn(min = 48.dp),
                        shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.textButtonColors(overlay, Color.White),
                    ) {
                        AppSymbol(R.drawable.shrink, size = 20.dp)
                        Text(stringResource(R.string.exit_full_screen), Modifier.padding(start = 8.dp))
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
        colors = IconButtonDefaults.iconButtonColors(overlay, Color.White),
    ) { AppSymbol(icon, description) }
}

private val FRAME = 56.dp

/** The photos around the one that is shown, which stays in the middle. */
@Composable
private fun Filmstrip(albumId: String, photos: List<Photo>, position: Int, images: ImageLoader, onSelect: (Int) -> Unit) {
    val strip = rememberLazyListState(position)
    LaunchedEffect(position, photos) { strip.animateScrollToItem(position) }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        LazyRow(
            Modifier.fillMaxWidth(),
            strip,
            PaddingValues(horizontal = (maxWidth - FRAME) / 2, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            itemsIndexed(photos, key = { _, photo -> photo.id }) { index, photo ->
                val isShown = index == position
                val description = stringResource(R.string.viewer_position, index + 1, photos.size)
                Thumbnail(
                    PhotoImage(albumId, photo.id, PhotoVariant.Thumbnail),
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
    onEditDate: (() -> Unit)?,
    privacy: String?,
    responses: (@Composable (Photo) -> Unit)?,
    modifier: Modifier,
) {
    val load by loader.state.collectAsStateWithLifecycle()
    LaunchedEffect(loader) { if (loader.state.value.data == null) loader.refresh() }
    SelectionContainer(modifier.background(palette.surface).windowInsetsPadding(WindowInsets.ime.only(WindowInsetsSides.Bottom))) {
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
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