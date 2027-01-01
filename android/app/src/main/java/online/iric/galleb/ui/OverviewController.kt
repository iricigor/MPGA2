package online.iric.galleb.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.OPENED_AT_ONCE
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.OverviewStep
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.isSameDayBefore
import online.iric.galleb.gallery.overviewOf

/** Changes by other people appear after this time, or when the user asks for them. */
private val KEPT = 10.minutes

/** The dates and places of the photos in all albums of the user. */
class OverviewController(
    private val scope: CoroutineScope,
    private val api: GallerySource,
    private val time: TimeSource = TimeSource.Monotonic,
) {
    private class Question(val today: LocalDate, val askedAt: TimeMark)

    private val _isAvailable = MutableStateFlow(false)
    val isAvailable = _isAvailable.asStateFlow()

    /** Grows with every change by the user, after which the known photos are outdated. */
    var changes = 0
        private set

    val reader = OverviewReader(scope, { changes }, time) { api.overview.step(it) }

    /** The photos for "On this day". Empty while there are none, also when they could not be loaded. */
    private val _memories = MutableStateFlow(emptyList<OverviewPhoto>())
    val memories = _memories.asStateFlow()
    private var question: Question? = null
    private var recalling: Job? = null

    /** @param isAvailable whether the gallery service can tell dates and places. */
    fun permit(isAvailable: Boolean) {
        _isAvailable.value = isAvailable
    }

    /** Call after photos or albums changed. */
    fun onChanged() {
        changes += 1
        question = null
    }

    /** Looks for the photos of this day in earlier years, unless it just did and the user did not [ask][isAsked] for it. */
    fun recall(today: LocalDate, isAsked: Boolean = false) {
        if (!_isAvailable.value) return
        val last = question
        if (!isAsked && last != null && last.today == today && last.askedAt.elapsedNow() < KEPT) return
        _memories.update { photos -> photos.filter { isSameDayBefore(it.date, today) } }
        question = Question(today, time.markNow())
        recalling?.cancel()
        recalling = scope.launch {
            try {
                _memories.value = api.overview.onThisDay(today)
            } catch (_: GalleryException) {
                // The start page is complete without them. The next visit asks again.
                question = null
            }
        }
    }
}

/** @property isComplete whether [photos] are all of them, although they can be a few minutes old. */
data class OverviewState(
    val photos: List<OverviewPhoto> = emptyList(),
    val isRunning: Boolean = false,
    val isComplete: Boolean = false,
    val problem: Problem? = null,
)

/** Reads the dates and places of photos in steps, and shows those that it knows so far. */
class OverviewReader(
    private val scope: CoroutineScope,
    private val changes: () -> Int,
    private val time: TimeSource = TimeSource.Monotonic,
    private val read: suspend (cursor: String?) -> OverviewStep,
) {
    private val _state = MutableStateFlow(OverviewState())
    val state = _state.asStateFlow()
    private var running: Job? = null
    private var startedAt: TimeMark? = null
    private var startedWith = 0

    /** Reads the photos unless they are known already. */
    fun start() {
        val isRecent = startedWith == changes() && startedAt?.let { it.elapsedNow() < KEPT } == true
        if (!isRecent || _state.value.problem != null) refresh()
    }

    /** The known photos stay on the screen meanwhile. */
    fun refresh(): Job {
        running?.cancel()
        startedAt = time.markNow()
        startedWith = changes()
        val before = _state.value
        _state.update { it.copy(isRunning = true, problem = null) }
        return scope.launch {
            // An album can be spread over two steps.
            val known = before.photos.associateBy { it.id }
            val found = linkedMapOf<String, OverviewPhoto>()
            val problem = try {
                inSteps(from = null) { cursor ->
                    val step = read(cursor)
                    step.photos.associateByTo(found) { it.id }
                    if (!before.isComplete) _state.update { it.copy(photos = (known + found).values.toList()) }
                    step.cursor
                }
                null
            } catch (e: GalleryException) {
                e.problem
            }
            _state.update {
                when {
                    problem == null -> OverviewState(found.values.toList(), isComplete = true)
                    problem.isTemporary -> it.copy(isRunning = false, problem = problem)
                    else -> OverviewState(problem = problem)
                }
            }
        }.also { running = it }
    }
}

/**
 * @property key what is open, or null for nothing.
 * @property photos the loaded ones, the oldest first.
 * @property hasMore whether some are not loaded yet.
 */
data class OpenedState(
    val key: String? = null,
    val photos: List<Favorite> = emptyList(),
    val hasMore: Boolean = false,
    val isRunning: Boolean = false,
    val problem: Problem? = null,
)

/** The photos of a place or day. There can be thousands of them, so they are loaded in parts. */
class OpenedPhotos(
    private val scope: CoroutineScope,
    private val changes: () -> Int,
    private val open: suspend (List<OverviewPhoto>) -> List<Favorite>,
) {
    private val _state = MutableStateFlow(OpenedState())
    val state = _state.asStateFlow()
    private var wanted = emptyList<OverviewPhoto>()

    /** How many of the [wanted] photos to load. */
    private var goal = OPENED_AT_ONCE

    /** By ID, with null for those that are gone. */
    private val known = mutableMapOf<String, Favorite?>()
    private var running: Job? = null
    private var startedWith = 0

    /** @param photos can become more while the [key] stays the same. */
    fun show(key: String, photos: List<OverviewPhoto>) {
        // Photos without a date come last, as in every other list.
        wanted = photos.sortedWith(compareBy({ it.date.isEmpty() }, { it.date }, { it.id }))
        if (key != _state.value.key || startedWith != changes()) {
            running?.cancel()
            running = null
            startedWith = changes()
            goal = OPENED_AT_ONCE
            known.clear()
            _state.value = OpenedState(key)
        }
        publish()
        if (_state.value.problem == null) load()
    }

    fun more() {
        if (running?.isActive == true) return
        goal += OPENED_AT_ONCE
        load()
    }

    /** Loads the photos that are missing, also after a problem. */
    fun load() {
        if (running?.isActive == true || missing().isEmpty()) return
        _state.update { it.copy(isRunning = true, problem = null) }
        running = scope.launch {
            val problem = try {
                while (true) {
                    val next = missing().ifEmpty { break }
                    val opened = open(next).associateBy { it.photo.id }
                    next.forEach { known[it.id] = opened[it.id] }
                    publish()
                }
                null
            } catch (e: GalleryException) {
                e.problem
            }
            _state.update { it.copy(isRunning = false, problem = problem) }
        }
    }

    /** The viewer came to the photo at this [index]. */
    fun follow(index: Int) {
        if (_state.value.hasMore && index >= _state.value.photos.size - PHOTOS_AHEAD) more()
    }

    fun showFavorite(photoId: String, isFavorite: Boolean) {
        known[photoId] = known[photoId]?.let { it.copy(photo = it.photo.copy(isFavorite = isFavorite)) }
        publish()
    }

    private fun missing() = wanted.take(goal).filter { it.id !in known }.take(OPENED_AT_ONCE)

    private fun publish() = _state.update { state ->
        state.copy(photos = wanted.mapNotNull { known[it.id] }, hasMore = wanted.any { it.id !in known })
    }
}

/** What a page with the map or the calendar works with, for one album or for all. */
class OverviewViewModel(gallery: GalleryViewModel, val albumId: String?) : ViewModel() {
    private val changes = { gallery.overview.changes }
    val reader = if (albumId == null) gallery.overview.reader else OverviewReader(viewModelScope, changes) { gallery.api.readAlbum(albumId) }
    val opened = OpenedPhotos(viewModelScope, changes, gallery.api.overview::open)
}

internal suspend fun GallerySource.readAlbum(id: String): OverviewStep {
    val album = album(id)
    val details = album.details ?: throw GalleryException(Problem.NoAccess)
    // The short list has all dates and places.
    val photos = if (details.photoList > 0) photoList(id) else photos(id)
    return OverviewStep(overviewOf(album, photos), cursor = null)
}
