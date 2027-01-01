package online.iric.galleb.ui

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle

/** The items of a page before the photos. */
private const val TOP_ITEMS = 1

/** At least so many lines around the screen get their details early, also when only the top of the page is on it. */
private const val LINES_AHEAD = 6

/** Where the user is in an album. The place stays the same when the photos get arranged in other rows. */
class PhotoPlace(val grid: LazyGridState, firstPhoto: MutableState<String?>) {
    private class Goal(val isLeftAloneWhenVisible: Boolean, val matches: (PhotoLine) -> Boolean)

    private var goal by mutableStateOf<Goal?>(null)

    private var lines = emptyList<PhotoLine>()
        set(value) {
            if (value === field) return
            field = value
            photoIds = value.photosAt(value.indices)
        }

    /** All photos in the order in which they are shown. */
    var photoIds = emptyList<String>()
        private set

    /** The position in the grid that follows the photos. */
    val end: Int get() = lines.size + TOP_ITEMS

    /** The photo at the top of the screen, or null at the start of the page. */
    private var firstPhoto by firstPhoto

    private var askedMonth: ShownMonth? = null

    /** The month at the top of the screen. */
    val shownMonth: ShownMonth?
        get() = grid.shownMonth(askedMonth) { item ->
            val line = minOf(item - TOP_ITEMS, lines.lastIndex)
            (line downTo 0).firstNotNullOfOrNull { lines[it] as? PhotoLine.Month }?.let { ShownMonth(it.period.key) }
        }

    fun showMonth(key: String?) {
        askedMonth = ShownMonth(key)
        goal = Goal(isLeftAloneWhenVisible = false) { it is PhotoLine.Month && it.period.key == key }
    }

    /** Scrolls to a photo, unless it was on the screen when the photos were last shown. */
    fun showPhoto(id: String) {
        goal = Goal(isLeftAloneWhenVisible = true) { line -> line is PhotoLine.Row && line.photos.any { it.id == id } }
    }

    /** Scrolls to this position in the grid, unless it was on the screen when the grid was last shown. */
    fun showItem(item: Int) {
        if (grid.layoutInfo.visibleItemsInfo.none { it.index == item }) grid.requestScrollToItem(item)
    }

    /** @param item the position in the grid. */
    fun lineAt(item: Int): PhotoLine? = lines.getOrNull(item - TOP_ITEMS)

    /** Has to be called before the grid that shows the [lines]. */
    @Composable
    fun Follow(lines: List<PhotoLine>) {
        DisposableEffect(lines, goal) {
            this@PhotoPlace.lines = lines
            if (lines.isNotEmpty()) {
                val target = goal
                goal = null
                if (target == null) stay(lines) else go(lines, target)
            }
            onDispose { }
        }
        LaunchedEffect(lines) {
            if (lines.isNotEmpty()) {
                snapshotFlow { grid.firstVisibleItemIndex }.collect { firstPhoto = lines.getOrNull(it - TOP_ITEMS)?.firstPhoto }
            }
        }
    }

    /** Loads the details of the photos on the screen first, and then of those around them. Has to be called after [Follow]. */
    @Composable
    fun LoadDetails(lines: List<PhotoLine>, nearby: NearbyDetails) {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        LaunchedEffect(lines, nearby, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                snapshotFlow { grid.layoutInfo.visibleItemsInfo.run { firstOrNull()?.index to lastOrNull()?.index } }
                    .collect { (first, last) ->
                        val shown = if (first == null || last == null) IntRange.EMPTY else first - TOP_ITEMS..last - TOP_ITEMS
                        nearby.near(photosNear(lines, shown), photoIds)
                    }
            }
        }
        LifecycleStartEffect(nearby) {
            onStopOrDispose { nearby.near(emptyList(), emptyList()) }
        }
    }

    private fun go(lines: List<PhotoLine>, target: Goal) {
        val item = lines.indexOfFirst(target.matches) + TOP_ITEMS
        val isVisible = grid.layoutInfo.visibleItemsInfo.any { it.index == item }
        if (item >= TOP_ITEMS && !(target.isLeftAloneWhenVisible && isVisible)) grid.requestScrollToItem(item)
    }

    private fun stay(lines: List<PhotoLine>) {
        val photo = firstPhoto ?: return
        if (lines.getOrNull(grid.firstVisibleItemIndex - TOP_ITEMS)?.holds(photo) == true) return
        val line = lines.indexOfFirst { it.holds(photo) }
        if (line >= 0) grid.requestScrollToItem(line + TOP_ITEMS)
    }
}

/** Loads the details of a few photos for as long as the page shows them. */
@Composable
fun LoadDetails(photoIds: List<String>, nearby: NearbyDetails) {
    LifecycleStartEffect(nearby, photoIds) {
        nearby.near(photoIds, photoIds)
        onStopOrDispose { nearby.near(emptyList(), emptyList()) }
    }
}

/**
 * The photos of the lines on the screen, then of as many lines below them and above them.
 *
 * @param shown may begin before the first line and end after the last one, where the page shows something else.
 */
fun photosNear(lines: List<PhotoLine>, shown: IntRange): List<String> {
    if (shown.isEmpty()) return emptyList()
    val more = maxOf(shown.count(), LINES_AHEAD)
    return lines.photosAt(shown) +
        lines.photosAt(shown.last + 1..shown.last + more) +
        lines.photosAt(shown.first - more..<shown.first)
}

private fun List<PhotoLine>.photosAt(places: IntRange): List<String> = (maxOf(places.first, 0)..minOf(places.last, lastIndex))
    .flatMap { place -> (this[place] as? PhotoLine.Row)?.photos.orEmpty().map { it.id } }

private val PhotoLine.firstPhoto: String
    get() = when (this) {
        is PhotoLine.Month -> period.items.first().id
        is PhotoLine.Row -> photos.first().id
    }

private fun PhotoLine.holds(photo: String): Boolean = when (this) {
    is PhotoLine.Month -> firstPhoto == photo
    is PhotoLine.Row -> photos.any { it.id == photo }
}

@Composable
fun rememberPhotoPlace(): PhotoPlace {
    val grid = rememberLazyGridState()
    val firstPhoto = rememberSaveable { mutableStateOf<String?>(null) }
    return remember(grid, firstPhoto) { PhotoPlace(grid, firstPhoto) }
}