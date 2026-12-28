package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.BulkResult
import online.iric.galleb.gallery.BulkWork
import online.iric.galleb.gallery.SkipReason
import online.iric.galleb.gallery.runBulk

enum class BulkAction { Delete, Move, Tag }

/**
 * An action that the user confirmed.
 *
 * @property size how many photos change with one request.
 * @property target the title of the album to which photos move.
 * @property refresh shows the changes in the gallery.
 * @property work calls its argument when files of deleted photos are still stored.
 */
class BulkJob(
    val action: BulkAction,
    val size: Int = 1,
    val target: String? = null,
    val refresh: suspend () -> Unit,
    val work: (onCleanup: () -> Unit) -> BulkWork,
)

/**
 * @property total how many photos this attempt is about.
 * @property settled how many of them are done or skipped.
 * @property result null while photos still change. It includes the attempts before.
 */
data class BulkState(
    val job: BulkJob,
    val total: Int,
    val settled: Int = 0,
    val isStopping: Boolean = false,
    val needsCleanup: Boolean = false,
    val result: BulkResult? = null,
)

/** Carries out one action after the other on several photos. */
class BulkController(private val scope: CoroutineScope) {
    private val _state = MutableStateFlow<BulkState?>(null)
    val state = _state.asStateFlow()

    /** @param skipped the photos that were left out before the start. */
    fun start(job: BulkJob, photoIds: List<String>, skipped: Map<SkipReason, Int> = emptyMap()) {
        if (_state.value == null) run(job, photoIds, BulkResult(skipped = skipped))
    }

    /** Tries the photos again that are left. */
    fun retry() {
        val state = _state.value ?: return
        state.result?.let { run(state.job, it.left, it, state.needsCleanup) }
    }

    /** Stops after the request that is on its way, so that no photo is left in between. */
    fun stop() = _state.update { it?.copy(isStopping = true) }

    /** Forgets the result. */
    fun close() = _state.update { state -> state?.takeIf { it.result == null } }

    private fun run(job: BulkJob, photoIds: List<String>, earlier: BulkResult, needsCleanup: Boolean = false) {
        _state.value = BulkState(job, photoIds.size, needsCleanup = needsCleanup)
        scope.launch {
            val result = runBulk(
                photoIds,
                job.size,
                isStopped = { _state.value?.isStopping == true },
                onProgress = { settled -> _state.update { it?.copy(settled = settled) } },
                job.work { _state.update { it?.copy(needsCleanup = true) } },
            )
            job.refresh()
            _state.update { it?.copy(result = result.after(earlier)) }
        }
    }
}
