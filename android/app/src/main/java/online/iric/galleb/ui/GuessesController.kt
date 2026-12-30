package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.MatchStrength
import online.iric.galleb.gallery.PhotoGuesses
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.UNCLEAR_SEARCH

/** Every guess costs the gallery service a whole search, so it waits a little longer than the search itself. */
private const val GUESS_PAUSE = 100L

/**
 * @property text what the photos may show, or empty when there is nothing to guess.
 * @property albumId the only album to look in, or empty for all of them.
 * @property found the best guess first, and the weak matches last.
 * @property showsWeak whether the user asked for the weak matches too.
 * @property nextMatch how well the first photo that is not [found] yet matches, if the gallery service tells it.
 * @property waiting how many photos cannot be found yet.
 * @property understood how the gallery service reads a text that combines searches, or null for a plain text.
 * @property isComplete whether there are no more guesses.
 * @property isCurrent false while the [photos] are still those of the text or album before.
 */
data class GuessesState(
    val text: String = "",
    val albumId: String = "",
    val found: List<Favorite> = emptyList(),
    val showsWeak: Boolean = false,
    val nextMatch: MatchStrength? = null,
    val waiting: Int = 0,
    val understood: String? = null,
    val isRunning: Boolean = false,
    val isComplete: Boolean = false,
    val isCurrent: Boolean = true,
    val problem: Problem? = null,
) {
    /** The ones to show. */
    val photos: List<Favorite> = if (showsWeak) found else found.filter { it.match != MatchStrength.Weak }

    /** Whether all other matches are [found]. The weak ones come after them. */
    val hasOnlyWeakLeft: Boolean get() = nextMatch == MatchStrength.Weak || found.any { it.match == MatchStrength.Weak }

    /** Whether [GuessesController.more] has anything to add to the [photos]. */
    val hasMore: Boolean
        get() = isCurrent && !isRunning && problem == null && found.isNotEmpty() && (!isComplete || photos.size < found.size)

    /** What to change in the text, when it cannot be searched for as it is. Asking again does not help then. */
    val hint: String? get() = (problem as? Problem.Failed)?.takeIf { it.code == UNCLEAR_SEARCH }?.message

    /** Whether there is anything to tell. */
    val isShown: Boolean
        get() = text.isNotEmpty() && (isRunning || problem != null || found.isNotEmpty() || waiting > 0)
}

/** Photos that may show what the user searches for. They come apart from the results of the [SearchController]. */
class GuessesController(private val scope: CoroutineScope, private val api: PhotoGuesses) {
    private val _state = MutableStateFlow(GuessesState())
    val state: StateFlow<GuessesState> = _state.asStateFlow()

    /** Where the next guesses begin. */
    private var cursor: String? = null
    private var isOutdated = false
    private var running: Job? = null

    /**
     * @param text empty when there is nothing to guess.
     * @param albumId looks only in this album, or in all of them when empty.
     */
    fun follow(text: String, albumId: String = "") {
        val state = _state.value
        when {
            text != state.text || text.isNotEmpty() && albumId != state.albumId -> start(text, albumId)
            isOutdated -> refresh()
        }
    }

    /** Shows more photos, and the weak matches once there are no others. */
    fun more() {
        val state = _state.value
        if (state.isRunning) return
        val isEnough = state.photos.size < state.found.size
        if (state.hasOnlyWeakLeft) showWeak()
        if (!isEnough) run(cursor)
    }

    fun showWeak() = _state.update { it.copy(showsWeak = true) }

    /** Goes on after a problem, or starts over when nothing was found before it. */
    fun retry() {
        if (isOutdated) refresh() else run(cursor)
    }

    /** Guesses again. The photos from before stay until there are as many new ones. */
    fun refresh(): Job {
        val state = _state.value
        if (state.text.isEmpty()) return scope.launch { }
        isOutdated = state.isCurrent && state.found.isNotEmpty()
        return run(null, goal = if (isOutdated) state.found.size else 0)
    }

    /** The user goes from the guesses to an album, where the photos may change. */
    fun expectChanges() {
        isOutdated = true
    }

    fun showFavorite(photoId: String, isFavorite: Boolean) = _state.update { state ->
        state.copy(
            found = state.found.map { if (it.photo.id == photoId) it.copy(photo = it.photo.copy(isFavorite = isFavorite)) else it },
        )
    }

    private fun start(text: String, albumId: String) {
        running?.cancel()
        cursor = null
        isOutdated = false
        if (text.isEmpty()) {
            _state.value = GuessesState()
        } else {
            _state.update { GuessesState(text, albumId, it.found, it.showsWeak, isCurrent = false) }
            run(null, pause = GUESS_PAUSE)
        }
    }

    /**
     * @param from the cursor of the first step, or null to replace the photos once the new ones are there.
     * @param goal how many photos are needed, if more than one step finds.
     */
    private fun run(from: String?, goal: Int = 0, pause: Long = 0): Job {
        running?.cancel()
        _state.update { it.copy(isRunning = true, problem = null) }
        val (text, albumId) = _state.value
        return scope.launch {
            delay(pause)
            val problem = try {
                val found = mutableListOf<Favorite>()
                var waiting = 0
                var understood: String? = null
                var nextMatch: MatchStrength? = null
                var next = from
                inSteps(from) { place ->
                    val step = api.find(text, albumId, place)
                    found += step.photos
                    waiting = step.waiting
                    understood = step.understood
                    nextMatch = step.nextMatch
                    next = step.cursor
                    next.takeIf { found.size < goal }
                }
                cursor = next
                isOutdated = false
                _state.update { state ->
                    val before = if (from == null) emptyList() else state.found
                    state.copy(
                        // The order can change between two steps, and then a photo may come twice.
                        found = (before + found).distinctBy { it.photo.id },
                        // Another text or album starts without the weak matches.
                        showsWeak = state.showsWeak && state.isCurrent,
                        nextMatch = nextMatch,
                        waiting = waiting,
                        understood = understood,
                        isComplete = next == null,
                        isCurrent = true,
                    )
                }
                null
            } catch (e: GalleryException) {
                e.problem
            }
            _state.update { state ->
                val known = if (state.isCurrent) state else state.copy(found = emptyList(), showsWeak = false, isCurrent = true)
                known.copy(isRunning = false, problem = problem)
            }
        }.also { running = it }
    }
}
