package online.iric.galleb.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.size.Size
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log2
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.CLOSEST_ZOOM
import online.iric.galleb.gallery.Coordinates
import online.iric.galleb.gallery.MapTile
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.PlaceGroup
import online.iric.galleb.gallery.groupPlaces
import online.iric.galleb.gallery.mapSize
import online.iric.galleb.gallery.placeLabel
import online.iric.galleb.gallery.project
import online.iric.galleb.ui.theme.palette

/** Loads the tiles of the map. Nothing contacts the map service before a map asks for its value. */
val LocalMapImages = staticCompositionLocalOf<Lazy<ImageLoader?>> { lazyOf(null) }

private const val LEAST_ZOOM = 1

/** The closest that the map goes by itself. */
private const val FIT_ZOOM = 11

/** Keeps the markers within the map. */
private const val FIT_PADDING = 56.0

/** Both are parts of the world's width: from the west, and from the north. */
data class WorldPoint(val x: Double, val y: Double)

fun worldPoint(place: Coordinates): WorldPoint = project(place, 0.0).let { WorldPoint(it.x / mapSize(0.0), it.y / mapSize(0.0)) }

/** The part of the world that a map shows. It measures itself in dp, for which the tiles are made. */
@Stable
class MapView(x: Double = 0.5, y: Double = 0.5, zoom: Double = LEAST_ZOOM.toDouble(), wasMoved: Boolean = false) {
    /** The place in the middle. */
    var x by mutableDoubleStateOf(x)
        private set
    var y by mutableDoubleStateOf(y)
        private set
    var zoom by mutableDoubleStateOf(zoom)
        private set

    /** Whether the user looks at something else than all photos. */
    var wasMoved by mutableStateOf(wasMoved)
        private set
    var width by mutableDoubleStateOf(0.0)
        private set
    var height by mutableDoubleStateOf(0.0)
        private set

    /** The zoom of the tiles to show. */
    val level: Int get() = zoom.roundToInt()

    /** From here on, the world fills the map. */
    val leastZoom: Int
        get() = (LEAST_ZOOM..CLOSEST_ZOOM).firstOrNull { mapSize(it.toDouble()) >= maxOf(width, height) } ?: CLOSEST_ZOOM

    fun resize(width: Double, height: Double) {
        this.width = width
        this.height = height
        look(x, y, zoom)
    }

    /** Shows all these places. */
    fun fit(places: List<WorldPoint>) {
        if (places.isEmpty()) return
        val (west, east) = places.minOf { it.x } to places.maxOf { it.x }
        val (north, south) = places.minOf { it.y } to places.maxOf { it.y }
        // Infinite for a single place.
        val size = minOf(
            (width - 2 * FIT_PADDING).coerceAtLeast(1.0) / (east - west),
            (height - 2 * FIT_PADDING).coerceAtLeast(1.0) / (south - north),
        )
        look((west + east) / 2, (north + south) / 2, floor(log2(size / mapSize(0.0))).coerceAtMost(FIT_ZOOM.toDouble()))
    }

    fun drag(byX: Double, byY: Double) {
        wasMoved = true
        look(x - byX / mapSize(zoom), y - byY / mapSize(zoom), zoom)
    }

    /** Keeps the place at [atX] and [atY] where it is. */
    fun zoomTo(zoom: Double, atX: Double = width / 2, atY: Double = height / 2) {
        wasMoved = true
        val goal = zoom.coerceIn(leastZoom.toDouble(), CLOSEST_ZOOM.toDouble())
        val change = 1 / mapSize(this.zoom) - 1 / mapSize(goal)
        look(x + (atX - width / 2) * change, y + (atY - height / 2) * change, goal)
    }

    private fun look(x: Double, y: Double, zoom: Double) {
        this.zoom = zoom.coerceIn(leastZoom.toDouble(), CLOSEST_ZOOM.toDouble())
        val half = (height / 2 / mapSize(this.zoom)).coerceAtMost(0.5)
        this.x = x.mod(1.0)
        this.y = y.coerceIn(half, 1 - half)
    }

    /** @param x can be outside of 0 to 1, for the same place on the next copy of the world. */
    fun left(x: Double): Double = (x - this.x) * mapSize(zoom) + width / 2

    fun top(y: Double): Double = (y - this.y) * mapSize(zoom) + height / 2

    /** The copy of a place that is the nearest to the middle. */
    fun nearest(x: Double): Double = x + (this.x - x).roundToInt()

    /** Includes markers just outside, which a small movement brings in. */
    fun isInSight(point: WorldPoint): Boolean =
        abs(left(nearest(point.x)) - width / 2) <= width * 0.6 && abs(top(point.y) - height / 2) <= height * 0.6

    /** The tiles in sight. Their columns go on beyond the edge of the world, where it starts again. */
    fun tiles(level: Int): List<MapTile> {
        if (width == 0.0 || height == 0.0) return emptyList()
        val count = 1 shl level
        val (halfWidth, halfHeight) = width / 2 / mapSize(zoom) to height / 2 / mapSize(zoom)
        val columns = floor((x - halfWidth) * count).toInt()..<ceil((x + halfWidth) * count).toInt()
        val rows = floor((y - halfHeight) * count).toInt().coerceAtLeast(0)..<ceil((y + halfHeight) * count).toInt().coerceAtMost(count)
        return rows.flatMap { row -> columns.map { column -> MapTile(level, column, row) } }
    }

    companion object {
        val Saver = listSaver<MapView, Any>(
            save = { listOf(it.x, it.y, it.zoom, it.wasMoved) },
            restore = { (x, y, zoom, wasMoved) -> MapView(x as Double, y as Double, zoom as Double, wasMoved as Boolean) },
        )
    }
}

/** The tile of the world for one that is beyond its edge. */
private fun MapTile.onEarth() = copy(column = column.mod(1 shl zoom))

/** Zooms smoothly, unless the user switched animations off. */
private class MapMotion(private val view: MapView, private val scope: CoroutineScope) {
    private var running: Job? = null

    /** Where the map goes, so that quick taps add up. */
    private var goal by mutableStateOf<Int?>(null)
    val level: Int get() = goal ?: view.level

    fun stop() {
        running?.cancel()
        goal = null
    }

    fun zoomBy(steps: Int, atX: Double = view.width / 2, atY: Double = view.height / 2) = zoomTo(level + steps, atX, atY)

    /** Tiles are sharp only at whole numbers. */
    fun settle(atX: Double, atY: Double) {
        if (goal == null && view.zoom != view.level.toDouble()) zoomTo(view.level, atX, atY)
    }

    private fun zoomTo(level: Int, atX: Double, atY: Double) {
        stop()
        val aim = level.coerceIn(view.leastZoom, CLOSEST_ZOOM)
        goal = aim
        running = scope.launch {
            animate(view.zoom.toFloat(), aim.toFloat(), animationSpec = tween(250)) { zoom, _ -> view.zoomTo(zoom.toDouble(), atX, atY) }
            view.zoomTo(aim.toDouble(), atX, atY)
            goal = null
        }
    }
}

/** Turns the light tiles into dark ones: inverted, with their hues turned back, and a bit softer. */
private val darkTiles = ColorFilter.colorMatrix(
    ColorMatrix(
        floatArrayOf(
            0.4908f, -1.2227f, -0.1231f, 0f, 230.8f,
            -0.3642f, -0.3677f, -0.1231f, 0f, 230.8f,
            -0.3642f, -1.2227f, 0.7319f, 0f, 230.8f,
            0f, 0f, 0f, 1f, 0f,
        ),
    ),
)

private class Marker(val group: PlaceGroup, val point: WorldPoint)

/**
 * A map with the photos where they were taken. Those that would overlap are one group.
 *
 * @param photos those with a location, the latest first.
 * @param tileImages loads the map itself, which is empty without it.
 * @param attempt loads missing tiles again when it changes.
 * @param onTiles is told whether tiles in sight could not be loaded.
 */
@Composable
fun TileMap(
    view: MapView,
    photos: List<OverviewPhoto>,
    images: ImageLoader,
    tileImages: ImageLoader?,
    attempt: Int,
    onOpen: (PlaceGroup) -> Unit,
    onTiles: (isMissing: Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(8.dp)
    val description = stringResource(R.string.map_label)
    val motion = rememberCoroutineScope().let { scope -> remember(view, scope) { MapMotion(view, scope) } }
    BoxWithConstraints(
        modifier.clip(shape).background(palette.subtle).border(1.dp, palette.border, shape)
            .semantics {
                contentDescription = description
                isTraversalGroup = true
            },
    ) {
        val (width, height) = maxWidth.value.toDouble() to maxHeight.value.toDouble()
        LaunchedEffect(view, width, height, photos) {
            view.resize(width, height)
            if (!view.wasMoved) view.fit(photos.mapNotNull { photo -> photo.location?.let(::worldPoint) })
        }
        MapContent(view, photos, images, tileImages, attempt, onOpen, onTiles, Modifier.mapGestures(view, motion))
        Column(Modifier.align(Alignment.TopEnd).padding(8.dp).background(palette.surface.copy(alpha = 0.9f), shape)) {
            IconAction(R.drawable.zoom_in, stringResource(R.string.map_zoom_in), { motion.zoomBy(1) }, enabled = motion.level < CLOSEST_ZOOM)
            IconAction(R.drawable.zoom_out, stringResource(R.string.map_zoom_out), { motion.zoomBy(-1) }, enabled = motion.level > view.leastZoom)
        }
        Box(Modifier.align(Alignment.BottomEnd).background(palette.surface.copy(alpha = 0.9f)).padding(horizontal = 8.dp)) {
            WebLink(stringResource(R.string.map_credits), "https://www.openstreetmap.org/copyright")
        }
    }
}

private fun Modifier.mapGestures(view: MapView, motion: MapMotion) = this
    .pointerInput(view) {
        detectTransformGestures { center, pan, zoom, _ ->
            view.drag(pan.x.toDouble() / density, pan.y.toDouble() / density)
            if (zoom != 1f) view.zoomTo(view.zoom + log2(zoom), center.x.toDouble() / density, center.y.toDouble() / density)
        }
    }
    .pointerInput(view) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false)
            motion.stop()
            var center = Offset(size.width / 2f, size.height / 2f)
            do {
                val event = awaitPointerEvent()
                if (event.changes.count { it.pressed } > 1) event.calculateCentroid().let { if (it.isSpecified) center = it }
            } while (event.changes.any { it.pressed })
            motion.settle(center.x.toDouble() / density, center.y.toDouble() / density)
        }
    }
    .pointerInput(view) {
        detectTapGestures(onDoubleTap = { motion.zoomBy(1, it.x.toDouble() / density, it.y.toDouble() / density) })
    }

/** Moving the map only places its content again, unless other tiles or markers come in sight. */
@Composable
private fun MapContent(
    view: MapView,
    photos: List<OverviewPhoto>,
    images: ImageLoader,
    tileImages: ImageLoader?,
    attempt: Int,
    onOpen: (PlaceGroup) -> Unit,
    onTiles: (isMissing: Boolean) -> Unit,
    modifier: Modifier,
) {
    val level by remember(view) { derivedStateOf { view.level } }
    val markers = remember(photos, level) { groupPlaces(photos, level).map { Marker(it, worldPoint(it.location)) } }
    val shownMarkers by remember(view, markers) { derivedStateOf { markers.filter { view.width > 0 && view.isInSight(it.point) } } }
    val tiles by remember(view) { derivedStateOf { view.tiles(view.level) } }
    // The tiles from before stay below those that are still loading.
    val loaded = remember { mutableStateSetOf<MapTile>() }
    val failed = remember { mutableStateSetOf<MapTile>() }
    val isMissing = tiles.any { it.onEarth() in failed }
    LaunchedEffect(isMissing) { onTiles(isMissing) }
    var settled by remember { mutableIntStateOf(level) }
    val isSettled = tiles.all { it.onEarth() in loaded }
    LaunchedEffect(isSettled, level) { if (isSettled) settled = level }
    val before by remember(view) {
        derivedStateOf {
            // Many small tiles would be left from a much closer view.
            if (settled == view.level || settled > view.level + 2) emptyList() else view.tiles(settled).filter { it.onEarth() in loaded }
        }
    }
    val isDark = palette.surface.luminance() < 0.5f
    Layout(
        modifier = modifier.fillMaxSize().clipToBounds(),
        content = {
            if (tileImages != null) (before + tiles).forEach { tile ->
                key(tile, attempt) {
                    Tile(tile, tileImages, isDark) { isLoaded ->
                        val (now, before) = if (isLoaded) loaded to failed else failed to loaded
                        now += tile.onEarth()
                        before -= tile.onEarth()
                    }
                }
            }
            shownMarkers.forEach { marker ->
                key(marker.group.key) { PhotoMarker(marker, images) { onOpen(marker.group) } }
            }
        },
    ) { measurables, constraints ->
        val placed = measurables.map { measurable ->
            when (val id = measurable.layoutId) {
                is MapTile -> {
                    // Both edges are rounded, so there are no gaps between the tiles.
                    val count = (1 shl id.zoom).toDouble()
                    val left = (view.left(id.column / count) * density).roundToInt()
                    val top = (view.top(id.row / count) * density).roundToInt()
                    val right = (view.left((id.column + 1) / count) * density).roundToInt()
                    val bottom = (view.top((id.row + 1) / count) * density).roundToInt()
                    Triple(measurable.measure(Constraints.fixed(right - left, bottom - top)), left, top)
                }
                else -> {
                    val point = (id as Marker).point
                    val marker = measurable.measure(Constraints())
                    val left = (view.left(view.nearest(point.x)) * density).roundToInt() - marker.width / 2
                    Triple(marker, left, (view.top(point.y) * density).roundToInt() - marker.height / 2)
                }
            }
        }
        layout(constraints.maxWidth, constraints.maxHeight) {
            // Not mirrored, whatever the language is.
            placed.forEach { (placeable, left, top) -> placeable.place(left, top) }
        }
    }
}

@Composable
private fun Tile(tile: MapTile, images: ImageLoader, isDark: Boolean, onDone: (isLoaded: Boolean) -> Unit) {
    val context = LocalContext.current
    val request = remember(tile, context) { ImageRequest.Builder(context).data(tile.onEarth()).size(Size.ORIGINAL).build() }
    AsyncImage(
        request,
        contentDescription = null,
        images,
        Modifier.layoutId(tile),
        onSuccess = { onDone(true) },
        onError = { onDone(false) },
        contentScale = ContentScale.FillBounds,
        colorFilter = if (isDark) darkTiles else null,
    )
}

@Composable
private fun PhotoMarker(marker: Marker, images: ImageLoader, onOpen: () -> Unit) {
    val latest = marker.group.photos.first()
    val description = stringResource(R.string.map_marker, photoCount(marker.group.photos.size), placeLabel(marker.group.location))
    val shape = RoundedCornerShape(8.dp)
    Box(
        Modifier.layoutId(marker).size(56.dp).clip(shape).background(Color.White).clickable(role = Role.Button, onClick = onOpen)
            .semantics(mergeDescendants = true) { contentDescription = description }.padding(2.dp),
    ) {
        Thumbnail(PhotoImage(latest.albumId, latest.id, PhotoVariant.Thumbnail), images, Modifier.fillMaxSize().clip(RoundedCornerShape(6.dp)))
        if (marker.group.photos.size > 1) PhotoCountBadge(marker.group.photos.size, Modifier.align(Alignment.BottomEnd))
    }
}

/** How many photos a thumbnail stands for. The label of the thumbnail tells it to screen readers. */
@Composable
internal fun PhotoCountBadge(count: Int, modifier: Modifier = Modifier) {
    Text(
        "$count",
        modifier.padding(3.dp).background(Color.Black.copy(alpha = 0.7f), CircleShape).padding(horizontal = 6.dp, vertical = 1.dp)
            .clearAndSetSemantics { },
        color = Color.White,
        fontSize = 12.sp,
        lineHeight = 15.sp,
        maxLines = 1,
    )
}
