package online.iric.galleb.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.AlbumPerson
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.SEARCH_TEXT_LENGTH
import online.iric.galleb.gallery.SearchChoices
import online.iric.galleb.gallery.SearchQuery
import online.iric.galleb.gallery.SearchStep

/** After so many photos a search waits until the user wants more. */
private const val PHOTOS_AT_ONCE = 100

/** The search goes on when the photo viewer is so close to the last result. */
internal const val PHOTOS_AHEAD = 5

private const val TYPING_PAUSE = 300L

/**
 * @property isAvailable false until the gallery service tells that it can search.
 * @property checked how many photos the search looked at.
 * @property isComplete whether it looked at all of them.
 * @property isCurrent false while the [photos] are still those of the query before.
 * @property problem why the search stopped.
 */
data class SearchState(
    val isAvailable: Boolean = false,
    val query: SearchQuery = SearchQuery(),
    val photos: List<Favorite> = emptyList(),
    val checked: Int = 0,
    val isRunning: Boolean = false,
    val isComplete: Boolean = false,
    val isCurrent: Boolean = true,
    val problem: Problem? = null,
) {
    fun with(step: SearchStep): SearchState {
        val before = if (isCurrent) this else SearchState()
        return copy(
            // An album whose date changes in between may come twice.
            photos = (before.photos + step.photos).distinctBy { it.photo.id },
            checked = before.checked + step.checked,
            isComplete = step.cursor == null,
            isCurrent = true,
        )
    }
}

/** @property isComplete whether all photos were looked at. */
class KnownChoices(val choices: SearchChoices, val isComplete: Boolean)

/** The search in the albums of the user. The gallery service looks through them step by step. */
class SearchController(private val scope: CoroutineScope, private val api: GallerySource) {
    private val _state = MutableStateFlow(SearchState())
    val state: StateFlow<SearchState> = _state.asStateFlow()

    /** What is in the search field. The search follows after a short pause. */
    var text by mutableStateOf("")
        private set

    /** Where the next step begins. */
    private var cursor: String? = null
    private var goal = PHOTOS_AT_ONCE
    private var isOutdated = false
    private var running: Job? = null
    private var typing: Job? = null
    private val choices = mutableMapOf<String, Loader<KnownChoices>>()

    fun permit(isAvailable: Boolean) = _state.update { it.copy(isAvailable = isAvailable) }

    /** @param isNew false when the user returns to these results. */
    fun show(query: SearchQuery, isNew: Boolean) {
        typing?.cancel()
        text = query.text
        when {
            isNew || query != _state.value.query -> start(query)
            isOutdated -> refresh()
        }
    }

    fun type(value: String) {
        text = value.take(SEARCH_TEXT_LENGTH)
        typing?.cancel()
        typing = scope.launch {
            delay(TYPING_PAUSE)
            submit()
        }
    }

    fun submit() = change { it }

    fun clear() {
        text = ""
        change { SearchQuery() }
    }

    /** What the user typed last counts too. */
    fun change(edit: (SearchQuery) -> SearchQuery) {
        typing?.cancel()
        val query = edit(_state.value.query.copy(text = text)).tidy()
        if (query != _state.value.query) start(query)
    }

    fun more() {
        goal = _state.value.photos.size + PHOTOS_AT_ONCE
        run(cursor)
    }

    /** Looks for more before the photo viewer runs out of results. */
    fun follow(index: Int, count: Int) {
        val state = _state.value
        val canGoOn = !state.isRunning && !state.isComplete && state.problem == null && !state.query.isEmpty
        if (canGoOn && index >= count - PHOTOS_AHEAD) more()
    }

    fun retry() {
        if (isOutdated) refresh() else run(cursor)
    }

    /** Searches again. The results from before stay until there are as many new ones. */
    fun refresh(): Job {
        val state = _state.value
        if (state.query.isEmpty) return scope.launch { }
        isOutdated = state.photos.isNotEmpty() && state.isCurrent
        goal = maxOf(PHOTOS_AT_ONCE, state.photos.size)
        if (!isOutdated) _state.update { it.copy(isCurrent = false, isComplete = false) }
        return run(null, isHidden = isOutdated)
    }

    /** The user goes from the results to an album, where the photos may change. */
    fun expectChanges() {
        isOutdated = true
    }

    /** A photo that loses its star stays among the favorites until [dropUnstarred], so that the star can be set again. */
    fun showFavorite(photoId: String, isFavorite: Boolean) = _state.update { state ->
        state.copy(
            photos = state.photos.map { if (it.photo.id == photoId) it.copy(photo = it.photo.copy(isFavorite = isFavorite)) else it },
        )
    }

    fun dropUnstarred() = _state.update { state ->
        if (state.query.isFavorite) state.copy(photos = state.photos.filter { it.photo.isFavorite == true }) else state
    }

    /** @param albumId empty for all albums. */
    fun choices(albumId: String): Loader<KnownChoices> = choices.getOrPut(albumId) {
        var isKnown = false
        Loader(scope) { show ->
            var found = SearchChoices()
            inSteps(null) { place ->
                val step = api.searchChoices(albumId, place)
                found += step.choices
                if (!isKnown) show(KnownChoices(found, isComplete = false))
                step.cursor
            }
            isKnown = true
            KnownChoices(found, isComplete = true)
        }
    }

    /** Somebody whom an album had among its [choices], also while those of another album are still loading. */
    fun person(id: String): AlbumPerson? = choices.values.firstNotNullOfOrNull { loader ->
        loader.state.value.data?.choices?.people?.find { person ->
            person.id == id || person.groupId == id || person.people.any { it.id == id }
        }
    }

    /** A connected person can stay selected while the search moves to another of their albums. */
    fun chooseAlbum(albumId: String) = change { query ->
        val person = person(query.personId)
        val isElsewhere = albumId.isNotEmpty() && person != null && person.albumId != albumId &&
            person.people.none { it.albumId == albumId }
        query.copy(albumId = albumId, personId = if (isElsewhere) "" else query.personId)
    }

    private fun start(query: SearchQuery) {
        running?.cancel()
        cursor = null
        goal = PHOTOS_AT_ONCE
        isOutdated = false
        if (query.isEmpty) {
            _state.update { SearchState(it.isAvailable) }
        } else {
            _state.update { it.copy(query = query, isComplete = false, isCurrent = false) }
            run(null)
        }
    }

    /**
     * Searches until the [goal] or the end.
     *
     * @param from the cursor of the first step.
     * @param isHidden whether the user sees the results only when all of them are there.
     */
    private fun run(from: String?, isHidden: Boolean = false): Job {
        running?.cancel()
        _state.update { it.copy(isRunning = true, problem = null) }
        val query = _state.value.query
        return scope.launch {
            var hidden = SearchState()
            var next = from
            val problem = try {
                inSteps(from) { place ->
                    val step = api.searchPhotos(query, place)
                    next = step.cursor
                    if (isHidden) {
                        hidden = hidden.with(step)
                    } else {
                        cursor = next
                        _state.update { it.with(step) }
                    }
                    val found = (if (isHidden) hidden else _state.value).photos.size
                    next.takeIf { found < goal }
                }
                if (isHidden) {
                    cursor = next
                    isOutdated = false
                    _state.update { it.copy(photos = hidden.photos, checked = hidden.checked, isComplete = hidden.isComplete) }
                }
                null
            } catch (e: GalleryException) {
                e.problem
            }
            _state.update { state ->
                val known = if (state.isCurrent) state else state.copy(photos = emptyList(), checked = 0, isCurrent = true)
                known.copy(isRunning = false, problem = problem)
            }
        }.also { running = it }
    }

}

/** @param step gets the cursor to go on from, and returns the next one or null to stop. */
internal suspend fun inSteps(from: String?, step: suspend (String?) -> String?) {
    var cursor = from
    do {
        val next = step(cursor)
        // It would go on forever.
        if (next != null && next == cursor) throw GalleryException(Problem.InvalidResponse)
        cursor = next
    } while (cursor != null)
}
