package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import kotlin.math.abs
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.ui.theme.palette

/**
 * One photo on the whole screen. Swiping goes to the photos before and after it.
 *
 * @param index the photo to begin with.
 * @param onShow tells which photo the user has swiped to.
 */
@Composable
fun PhotoViewer(
    album: Album,
    photos: List<Photo>,
    index: Int,
    images: ImageLoader,
    details: (photoId: String) -> Loader<PhotoDetails>,
    onShow: (Photo) -> Unit,
    onClose: () -> Unit,
    tools: @Composable () -> Unit = {},
) {
    val currentPhotos by rememberUpdatedState(photos)
    val currentOnShow by rememberUpdatedState(onShow)
    val pager = remember { PagerState(index) { currentPhotos.size } }
    LaunchedEffect(pager) {
        snapshotFlow { pager.settledPage }.collect { page -> currentPhotos.getOrNull(page)?.let(currentOnShow) }
    }
    BackHandler(onBack = onClose)

    val position = pager.currentPage.coerceIn(photos.indices)
    val photo = photos[position]
    var showsOriginal by rememberSaveable(photo.id) { mutableStateOf(false) }
    var showsProperties by rememberSaveable { mutableStateOf(false) }
    // Opening and closing the properties changes the space for the photo.
    val zoom = remember(photo.id, showsProperties) { Zoom() }

    val title = stringResource(R.string.viewer)
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .semantics { paneTitle = title }
            .background(palette.page)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
    ) {
        val isWide = maxWidth > 720.dp
        val panelHeight = maxHeight * 0.45f
        val aboveBottomEdge = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
        val stage = @Composable { modifier: Modifier ->
            Stage(photos, pager, zoom, modifier) { page ->
                val variant = if (page == position && showsOriginal) PhotoVariant.Original else PhotoVariant.Preview
                ZoomablePhoto(
                    image = PhotoImage(album.id, photos[page].id, variant),
                    name = photos[page].name,
                    images = images,
                    zoom = if (page == position) zoom else null,
                )
            }
        }
        Column(Modifier.fillMaxSize()) {
            Bar(
                stringResource(R.string.viewer_caption, photo.name, position + 1, photos.size),
                isCover = photo.id == album.details?.coverPhotoId,
                isWide,
            ) {
                ToolButton(
                    stringResource(if (showsOriginal) R.string.view_preview else R.string.view_original),
                    onClick = { showsOriginal = !showsOriginal },
                )
                ToolButton(
                    stringResource(R.string.properties),
                    onClick = { showsProperties = !showsProperties },
                    Modifier.semantics { selected = showsProperties },
                )
                ToolButton(stringResource(R.string.close), onClose)
                tools()
            }
            if (isWide) {
                Row(Modifier.weight(1f)) {
                    stage(Modifier.weight(1f).then(aboveBottomEdge))
                    if (showsProperties) PropertiesPanel(details(photo.id), Modifier.width(320.dp).fillMaxHeight())
                }
            } else {
                stage(Modifier.weight(1f).then(if (showsProperties) Modifier else aboveBottomEdge))
                if (showsProperties) {
                    PropertiesPanel(details(photo.id), Modifier.fillMaxWidth().heightIn(max = panelHeight))
                }
            }
        }
    }
}

@Composable
private fun Bar(caption: String, isCover: Boolean, isWide: Boolean, tools: @Composable () -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            if (isWide) Modifier.weight(1f) else Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(caption, Modifier.weight(1f).announced(), overflow = TextOverflow.Ellipsis, maxLines = 3)
            if (isCover) Text(stringResource(R.string.album_cover), fontWeight = FontWeight.SemiBold)
        }
        tools()
    }
}

/** The pages with the photos, and the buttons that go from one to the next. */
@Composable
private fun Stage(
    photos: List<Photo>,
    pager: PagerState,
    zoom: Zoom,
    modifier: Modifier,
    page: @Composable (Int) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var fingers by remember { mutableIntStateOf(0) }

    fun step(change: Int) {
        zoom.reset()
        val from = pager.targetPage
        val to = (from + change).mod(photos.size)
        scope.launch { if (abs(to - from) == 1) pager.animateScrollToPage(to) else pager.scrollToPage(to) }
    }

    Box(
        modifier.pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) fingers = awaitPointerEvent(PointerEventPass.Initial).changes.count { it.pressed }
            }
        },
    ) {
        HorizontalPager(
            pager,
            Modifier.fillMaxSize(),
            beyondViewportPageCount = 1,
            // One finger moves an enlarged photo, and two fingers enlarge it.
            userScrollEnabled = !zoom.isActive && fingers < 2,
            key = { photos[it].id },
        ) { page(it) }
        if (photos.size > 1) {
            StepButton(stringResource(R.string.previous_photo), 0f, { step(-1) }, Modifier.align(Alignment.CenterStart))
            StepButton(stringResource(R.string.next_photo), 180f, { step(1) }, Modifier.align(Alignment.CenterEnd))
        }
    }
}

@Composable
private fun StepButton(description: String, rotation: Float, onClick: () -> Unit, modifier: Modifier) {
    OutlinedIconButton(
        onClick = onClick,
        modifier = modifier.padding(horizontal = 12.dp).size(48.dp),
        shape = RoundedCornerShape(8.dp),
        colors = IconButtonDefaults.outlinedIconButtonColors(palette.surface, palette.text),
        border = BorderStroke(1.dp, palette.controlBorder),
    ) {
        Icon(painterResource(R.drawable.chevron_left), description, Modifier.rotate(rotation))
    }
}

@Composable
private fun PropertiesPanel(loader: Loader<PhotoDetails>, modifier: Modifier) {
    val load by loader.state.collectAsStateWithLifecycle()
    LaunchedEffect(loader) { if (loader.state.value.data == null) loader.refresh() }
    SelectionContainer(modifier.background(palette.surface)) {
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Heading(stringResource(R.string.properties), 17.6.sp)
            val photo = load.data
            val problem = load.problem
            if (photo != null) {
                Property(stringResource(R.string.property_name), photo.name)
                Property(stringResource(R.string.property_type), photo.contentType)
                Property(stringResource(R.string.property_size), fileSize(photo.size))
                Property(
                    stringResource(R.string.property_dimensions),
                    stringResource(R.string.dimensions, photo.width, photo.height),
                )
                photo.properties.forEach { (label, value) -> Property(label, value) }
            } else if (problem != null) {
                Text(problem.text(), Modifier.announced(), color = palette.error.text)
                ToolButton(stringResource(R.string.retry), onClick = { loader.refresh() })
            } else {
                Text(stringResource(R.string.properties_loading), Modifier.announced())
            }
        }
    }
}

@Composable
private fun Property(label: String, value: String) {
    Column {
        Text(label, color = palette.muted, fontSize = 13.6.sp)
        Text(value)
    }
}
