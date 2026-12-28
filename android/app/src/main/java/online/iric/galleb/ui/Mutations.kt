package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Problem

data class MutationState(
    val busy: Boolean = false, val problem: Problem? = null,
    val completed: Boolean = false, val cleanupPending: Boolean = false,
    /** What was done, when there is more to tell than that it was saved. */
    val message: String? = null,
)

class Mutations(private val scope: CoroutineScope, private val refresh: suspend () -> Unit) {
    private val _state = MutableStateFlow(MutationState())
    val state = _state.asStateFlow()

    /** Forgets how the last change went, before another one. */
    fun clear() {
        if (!_state.value.busy) _state.value = MutationState()
    }

    fun reportCleanup(pending: Boolean) {
        _state.value = MutationState(completed = true, cleanupPending = pending)
    }

    /**
     * @param message tells what was done, instead of the usual text.
     * @param messageOf the same for when only the change itself knows it.
     * @param pendingMessage the same for when the service still has something to clean up.
     * @param change returns whether that is so.
     */
    fun run(
        onSuccess: () -> Unit = {},
        message: String? = null,
        pendingMessage: String? = null,
        messageOf: (() -> String?)? = null,
        change: suspend () -> Boolean,
    ) {
        if (_state.value.busy) return
        _state.value = MutationState(busy = true)
        scope.launch {
            try {
                val pending = change()
                refresh()
                _state.value = MutationState(completed = true, cleanupPending = pending, message = if (pending) pendingMessage else messageOf?.invoke() ?: message)
                onSuccess()
            } catch (e: GalleryException) {
                _state.value = MutationState(problem = e.problem)
                if (e.problem == Problem.NoAccess || e.problem is Problem.SignedOut) refresh()
            }
        }
    }
}
