package online.iric.galleb.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Photo

/** The photo at [x] in a row, or the nearest one. */
fun PhotoLine.Row.photoAt(x: Float, gap: Float): Photo {
    var end = -gap / 2
    return photos.firstOrNull { photo ->
        end += width(photo) + gap
        x < end
    } ?: photos.last()
}

/**
 * What a drag chooses: all photos from the one where it started to the one it has reached. A drag that starts on a
 * chosen photo takes photos away instead.
 *
 * @param order the IDs of all photos as they are shown.
 * @param before the chosen photos when the finger came down.
 */
class DragRange(private val order: List<String>, private val start: String, private val before: Set<String>) {
    private val places = order.withIndex().associate { (place, id) -> id to place }

    fun chosen(current: String): Set<String> {
        val from = places[start] ?: return before
        val to = places[current] ?: return before
        val range = order.subList(minOf(from, to), maxOf(from, to) + 1).toSet()
        return if (start in before) before - range else before + range
    }
}

/** At this distance from the upper and lower edge, a drag scrolls the photos. */
private val EDGE = 72.dp

/** The highest speed of that scrolling, at the edge itself. */
private val EDGE_SPEED = 900.dp

/**
 * Chooses the photos over which a finger moves after a long press.
 *
 * The long press itself belongs to the photo, where a screen reader finds it as well.
 */
@Composable
fun Modifier.dragSelection(place: PhotoPlace, selection: Selection): Modifier {
    val current by rememberUpdatedState(selection)
    val isMirrored = LocalLayoutDirection.current == LayoutDirection.Rtl
    return pointerInput(place, isMirrored) {
        coroutineScope {
            fun photoAt(position: Offset) = place.photoAt(position, size, density, isMirrored)
            fun edgeSpeed(y: Float): Float {
                val edge = EDGE.toPx()
                val beyond = if (y < edge) y - edge else maxOf(y - (size.height - edge), 0f)
                return (beyond / edge).coerceIn(-1f, 1f) * EDGE_SPEED.toPx()
            }
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val before = current.ids.orEmpty()
                val press = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
                val start = photoAt(press.position)?.id ?: return@awaitEachGesture
                val range = DragRange(place.photoIds, start, before)
                var position = press.position
                var reached = start
                var hasMoved = false
                fun reach() {
                    val id = photoAt(position)?.id ?: return
                    if (id == reached) return
                    reached = id
                    current.onChange?.invoke(range.chosen(id))
                }
                val scrolling = launch {
                    var last = withFrameNanos { it }
                    while (true) {
                        val now = withFrameNanos { it }
                        val speed = edgeSpeed(position.y)
                        if (speed != 0f && hasMoved) {
                            place.grid.scrollBy(speed * (now - last) / 1_000_000_000f)
                            reach()
                        }
                        last = now
                    }
                }
                try {
                    while (true) {
                        // Before the photo gets the events, which keeps them to itself after a long press.
                        val change = awaitPointerEvent(PointerEventPass.Initial).changes.find { it.id == down.id }
                        if (change == null || !change.pressed) break
                        position = change.position
                        if ((position - press.position).getDistance() > viewConfiguration.touchSlop) hasMoved = true
                        change.consume()
                        reach()
                    }
                } finally {
                    scrolling.cancel()
                }
            }
        }
    }
}

/** @param size of the grid. */
private fun PhotoPlace.photoAt(position: Offset, size: IntSize, density: Float, isMirrored: Boolean): Photo? {
    val y = position.y + grid.layoutInfo.viewportStartOffset
    val item = grid.layoutInfo.visibleItemsInfo.find { y >= it.offset.y && y < it.offset.y + it.size.height } ?: return null
    val row = lineAt(item.index) as? PhotoLine.Row ?: return null
    val x = position.x - (size.width - item.size.width) / 2f
    return row.photoAt((if (isMirrored) item.size.width - x else x) / density, PHOTO_GAP.value)
}
