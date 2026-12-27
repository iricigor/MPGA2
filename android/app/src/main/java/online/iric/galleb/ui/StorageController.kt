package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.StorageUsage

data class StorageState(
    val allowed: Boolean = false,
    val loading: Boolean = false,
    val data: StorageUsage? = null,
    val problem: Problem? = null,
)

/** Account-scoped measurements; revocation cancels requests and discards privileged data. */
class StorageController(private val scope: CoroutineScope, private val measure: suspend () -> StorageUsage) {
    private val mutable = MutableStateFlow(StorageState())
    val state = mutable.asStateFlow()
    private var running: Job? = null
    private var revision = 0

    fun permit(allowed: Boolean) {
        if (!allowed) {
            revision++
            running?.cancel()
            mutable.value = StorageState()
        } else {
            mutable.value = mutable.value.copy(allowed = true)
        }
    }

    fun refresh(): Job {
        running?.takeIf { it.isActive }?.let { return it }
        if (!mutable.value.allowed) return Job().apply { complete() }
        val current = revision
        mutable.value = mutable.value.copy(loading = true, data = null, problem = null)
        return scope.launch {
            try {
                val data = measure()
                if (current == revision) mutable.value = StorageState(allowed = true, data = data)
            } catch (e: GalleryException) {
                if (current == revision) {
                    val denied = e.problem == Problem.NoAccess || e.problem is Problem.SignedOut ||
                        (e.problem is Problem.Failed && e.problem.status == 403)
                    mutable.value = StorageState(allowed = !denied, problem = e.problem)
                }
            }
        }.also { running = it }
    }
}
