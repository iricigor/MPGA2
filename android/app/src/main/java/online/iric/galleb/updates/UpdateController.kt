package online.iric.galleb.updates

import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class UpdatePhase { Idle, Checking, Unpublished, Current, Available, Downloading, Ready }

data class UpdateState(
    val phase: UpdatePhase = UpdatePhase.Idle,
    val release: UpdateRelease? = null,
    val received: Long = 0,
    val file: File? = null,
    val problem: UpdateProblem? = null,
    val installRequested: Boolean = false,
)

class UpdateController(
    private val scope: CoroutineScope,
    val updates: AppUpdates,
    private val installedCode: Int,
) {
    private val mutable = MutableStateFlow(UpdateState())
    val state = mutable.asStateFlow()
    private var running: Job? = null
    @Volatile private var revision = 0

    fun check() {
        if (!updates.enabled || running?.isActive == true) return
        val current = ++revision
        mutable.value = UpdateState(UpdatePhase.Checking)
        running = scope.launch {
            try {
                val release = updates.check()
                release?.validate()
                if (current == revision) mutable.value = when {
                    release == null -> UpdateState(UpdatePhase.Unpublished)
                    release.versionCode <= installedCode -> UpdateState(UpdatePhase.Current)
                    else -> UpdateState(UpdatePhase.Available, release)
                }
            } catch (e: UpdateException) {
                if (current == revision) mutable.value = UpdateState(problem = e.problem)
            }
        }
    }

    fun download() {
        val offer = mutable.value
        if (!updates.enabled || offer.phase != UpdatePhase.Available || running?.isActive == true) return
        val release = offer.release ?: return
        val current = ++revision
        mutable.value = UpdateState(UpdatePhase.Downloading, release)
        running = scope.launch {
            try {
                val file = updates.download(release) { received ->
                    mutable.update {
                        if (current == revision && it.phase == UpdatePhase.Downloading) it.copy(received = received) else it
                    }
                }
                if (current == revision) {
                    mutable.value = UpdateState(UpdatePhase.Ready, release, file = file, installRequested = true)
                }
            } catch (e: UpdateException) {
                if (current == revision) mutable.value = UpdateState(UpdatePhase.Available, release, problem = e.problem)
            }
        }
    }

    fun cancel() {
        revision++
        running?.cancel()
        mutable.value = UpdateState()
    }

    fun requestInstall() {
        if (mutable.value.phase == UpdatePhase.Ready) mutable.update { it.copy(installRequested = true, problem = null) }
    }

    /** Consume before opening another activity, so recomposition/rotation cannot launch the installer twice. */
    fun takeInstallRequest(): File? {
        val value = mutable.value
        if (!value.installRequested) return null
        mutable.value = value.copy(installRequested = false)
        return value.file
    }

    fun report(problem: UpdateProblem?) {
        mutable.update { it.copy(problem = problem) }
    }
}
