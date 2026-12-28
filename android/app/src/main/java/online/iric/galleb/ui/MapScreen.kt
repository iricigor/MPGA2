package online.iric.galleb.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.PLACE_ZOOM
import online.iric.galleb.gallery.UNPLACED
import online.iric.galleb.gallery.WEBSITE
import online.iric.galleb.gallery.groupPlaces
import online.iric.galleb.gallery.latestFirst
import online.iric.galleb.gallery.photosOfGroup
import online.iric.galleb.gallery.placeLabel
import online.iric.galleb.ui.theme.palette

/** The photos where they were taken, on a map and as a list of places. The list never needs the map service. */
@Composable
fun MapScreen(
    overview: OverviewViewModel,
    gallery: GalleryViewModel,
    header: Header,
    onAlbum: (albumId: String, photoId: String) -> Unit,
    onBack: () -> Unit,
) {
    val state = overviewState(overview, gallery)
    val album = overviewAlbum(overview, gallery, state)
    val resources = LocalResources.current
    val view = rememberSaveable(saver = MapView.Saver) { MapView() }
    val grid = rememberLazyGridState()
    var attempt by remember { mutableIntStateOf(0) }
    var openedKey by rememberSaveable { mutableStateOf<String?>(null) }
    val opened = remember(state.photos, openedKey) { openedKey?.let { photosOfGroup(state.photos, it) } }
    val isGone = opened?.isEmpty() == true && state.isComplete && !state.isRunning
    LaunchedEffect(isGone) { if (isGone) openedKey = null }
    val shownKey = openedKey
    if (shownKey != null && opened != null) {
        val location = opened.firstOrNull()?.location
        key(shownKey) {
            OpenedPhotosPage(
                overview, gallery, header, state, shownKey, opened,
                title = when {
                    shownKey == UNPLACED -> stringResource(R.string.map_unplaced)
                    location == null -> stringResource(R.string.map_opened)
                    else -> stringResource(R.string.map_near, placeLabel(location))
                },
                facts = joinFacts(photoCount(opened.size), resources.dateRange(opened), album ?: resources.albumNames(opened)),
                back = stringResource(R.string.map),
                onBack = { openedKey = null },
                onAlbum,
            )
        }
        return
    }
    val located = remember(state.photos) { latestFirst(state.photos.filter { it.location != null }) }
    val places = remember(located) { groupPlaces(located, PLACE_ZOOM) }
    val unplaced = state.photos.size - located.size
    GalleryPage(
        onRefresh = {
            attempt += 1
            overview.reader.refresh()
        },
        state = grid,
        isLoaded = state.photos.isNotEmpty() || state.isComplete || state.problem != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            OverviewBack(album, onBack)
            PageTitle(stringResource(R.string.map), Modifier.padding(top = 8.dp, bottom = 8.dp))
            if (located.isNotEmpty()) {
                MutedText(pluralStringResource(R.plurals.map_places, places.size, photoCount(located.size), places.size))
                PhotoMap(view, located, gallery, attempt, onOpen = { openedKey = it })
            }
            OverviewProgress(state, { overview.reader.refresh() }, header.onSignOut)
            if (unplaced > 0) {
                FlowRow(
                    Modifier.padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(24.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    MutedText(pluralStringResource(R.plurals.map_without_location, unplaced, unplaced))
                    LinkButton(stringResource(R.string.map_show_unplaced), onClick = { openedKey = UNPLACED })
                }
            }
            if (located.isNotEmpty()) {
                Heading(stringResource(R.string.map_list), 20.sp, Modifier.padding(top = 20.dp, bottom = 8.dp))
            } else if (state.isComplete && !state.isRunning) {
                EmptyState(stringResource(R.string.map_empty))
            }
        },
    ) {
        val content: LazyGridScope.() -> Unit = {
            items(places, key = { it.key }) { place ->
                OverviewRow(
                    place.photos.first(),
                    placeLabel(place.location),
                    joinFacts(
                        photoCount(place.photos.size),
                        resources.dateRange(place.photos),
                        if (album == null) resources.albumNames(place.photos) else null,
                    ),
                    gallery.images,
                    onClick = { openedKey = place.key },
                )
            }
        }
        content
    }
}

/** The map, or the question whether to load it from its service. */
@Composable
private fun PhotoMap(
    view: MapView,
    photos: List<OverviewPhoto>,
    gallery: GalleryViewModel,
    attempt: Int,
    onOpen: (key: String) -> Unit,
) {
    val views = gallery.views
    if (!views.showsMap) {
        val shape = RoundedCornerShape(8.dp)
        Column(
            Modifier.padding(top = 12.dp).fillMaxWidth().border(1.dp, palette.border, shape).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Heading(stringResource(R.string.map_question), 18.sp)
            Text(stringResource(R.string.map_question_service))
            MutedText(stringResource(R.string.map_question_choice))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                ActionButton(stringResource(R.string.map_show), onClick = { views.showsMap = true }, isPrimary = true)
                WebLink(stringResource(R.string.privacy_policy), "$WEBSITE/privacy")
            }
        }
        return
    }
    var hasFailed by remember { mutableStateOf(false) }
    val screen = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    TileMap(
        view, photos, gallery.images, LocalMapImages.current.value, attempt,
        onOpen = { onOpen(it.key) },
        onTiles = { isMissing -> hasFailed = isMissing },
        Modifier.padding(top = 12.dp).fillMaxWidth().height(minOf(420.dp, screen * 0.55f)),
    )
    if (hasFailed) MutedText(stringResource(R.string.map_problem), Modifier.padding(top = 8.dp).announced())
    FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        LinkButton(stringResource(R.string.map_stop), onClick = { views.showsMap = false })
        WebLink(stringResource(R.string.map_report), "https://www.openstreetmap.org/fixthemap")
    }
}
