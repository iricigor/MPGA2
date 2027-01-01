package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Problem

/** What is known so far. A temporary [problem] leaves the [data] from before in place. */
data class Load<out T>(
    val data: T? = null,
    val problem: Problem? = null,
    /** Counts the requests. Images that failed to load try again when it changes. */
    val attempt: Int = 0,
)

/**
 * Loads something as often as needed, and remembers the last result.
 *
 * @param load may call `show` with a first part of the result while it loads the rest.
 */
class Loader<T>(
    private val scope: CoroutineScope,
    initial: T? = null,
    private val load: suspend (show: (T) -> Unit) -> T,
) {
    private val _state = MutableStateFlow(Load(initial))
    val state: StateFlow<Load<T>> = _state.asStateFlow()

    private var running: Job? = null

    /** Loads again, or returns the request that is still running. */
    fun refresh(): Job {
        running?.let { if (it.isActive) return it }
        _state.update { it.copy(problem = null, attempt = it.attempt + 1) }
        return scope.launch {
            try {
                val data = load(::show)
                show(data)
            } catch (e: GalleryException) {
                _state.update { it.copy(data = it.data.takeIf { e.problem.isTemporary }, problem = e.problem) }
            }

        }.also { running = it }
    }

    /** A confirmed mutation invalidates even a read that began before it. */
    fun reload(): Job {
        running?.cancel()
        running = null
        return refresh()
    }

    /** Changes what is known without asking for all of it again. A request that began earlier would undo the change. */
    fun update(change: (T) -> T) {
        _state.update { it.copy(data = it.data?.let(change)) }
        if (running?.isActive == true) reload()
    }

    /** Adds to what is known. A request that is still running goes on, because it doesn't undo this. */
    fun amend(change: (T) -> T) = _state.update { it.copy(data = it.data?.let(change)) }

    private fun show(data: T) = _state.update { it.copy(data = data) }
}
