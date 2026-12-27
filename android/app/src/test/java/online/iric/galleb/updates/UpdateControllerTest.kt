package online.iric.galleb.updates

import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UpdateControllerTest {
    private val release = UpdateRelease(
        12, "1.2.3",
        "https://github.com/iricigor/MPGA2/releases/download/android-v1.2.3-12/galleb-release.apk",
        10, "a".repeat(64),
    )

    private inner class FakeUpdates(override val enabled: Boolean = true) : AppUpdates {
        override val versionName = "1.0.0"
        var checks = 0
        var downloads = 0
        var available: UpdateRelease? = release
        var failure: UpdateProblem? = null
        var waiting: CompletableDeferred<Unit>? = null
        override suspend fun check(): UpdateRelease? {
            checks++
            waiting?.await()
            failure?.let { throw UpdateException(it) }
            return available
        }
        override suspend fun download(release: UpdateRelease, progress: (Long) -> Unit): File {
            downloads++
            progress(5)
            waiting?.await()
            failure?.let { throw UpdateException(it) }
            return File("verified.apk")
        }
    }

    @Test
    fun `checks only when requested and never downloads an offer without confirmation`() = runTest {
        val source = FakeUpdates()
        val controller = UpdateController(this, source, 2)
        runCurrent()
        assertEquals(0, source.checks)
        controller.download()
        controller.check()
        controller.check()
        runCurrent()
        assertEquals(1, source.checks)
        assertEquals(UpdatePhase.Available, controller.state.value.phase)
        assertEquals(0, source.downloads)
        controller.download()
        controller.download()
        runCurrent()
        assertEquals(1, source.downloads)
        assertEquals(UpdatePhase.Ready, controller.state.value.phase)
        assertTrue(controller.state.value.installRequested)
        assertEquals(File("verified.apk"), controller.takeInstallRequest())
        assertNull(controller.takeInstallRequest())
        controller.report(UpdateProblem.InstallPermission)
        assertFalse(controller.state.value.installRequested)
        controller.requestInstall()
        assertNull(controller.state.value.problem)
        assertEquals(File("verified.apk"), controller.takeInstallRequest())
    }

    @Test
    fun `does not offer equal or older versions and distinguishes no publication`() = runTest {
        val source = FakeUpdates()
        val controller = UpdateController(this, source, 12)
        for (code in listOf(11, 12)) {
            source.available = release.copy(versionCode = code, downloadUrl = release.downloadUrl.replace("-12/", "-$code/"))
            controller.check()
            runCurrent()
            assertEquals(UpdatePhase.Current, controller.state.value.phase)
        }
        source.available = null
        controller.check()
        runCurrent()
        assertEquals(UpdatePhase.Unpublished, controller.state.value.phase)
    }

    @Test
    fun `debug builds cannot check or download production updates`() = runTest {
        val source = FakeUpdates(enabled = false)
        val controller = UpdateController(this, source, 1)
        controller.check()
        controller.download()
        runCurrent()
        assertEquals(0, source.checks)
        assertEquals(0, source.downloads)
        assertEquals(UpdateState(), controller.state.value)
    }

    @Test
    fun `failure is explicit retryable and never launches an unverified download`() = runTest {
        val source = FakeUpdates()
        val controller = UpdateController(this, source, 2)
        source.failure = UpdateProblem.Network
        controller.check()
        runCurrent()
        assertEquals(UpdateProblem.Network, controller.state.value.problem)
        source.failure = null
        controller.check()
        runCurrent()
        source.failure = UpdateProblem.InvalidApk
        controller.download()
        runCurrent()
        assertEquals(UpdatePhase.Available, controller.state.value.phase)
        assertEquals(UpdateProblem.InvalidApk, controller.state.value.problem)
        assertNull(controller.takeInstallRequest())
        controller.requestInstall()
        assertNull(controller.takeInstallRequest())
        source.failure = null
        controller.download()
        runCurrent()
        assertEquals(UpdatePhase.Ready, controller.state.value.phase)
    }

    @Test
    fun `cancelling check or download discards progress and never requests installation`() = runTest {
        val source = FakeUpdates()
        val controller = UpdateController(this, source, 2)
        source.waiting = CompletableDeferred()
        controller.check()
        runCurrent()
        controller.cancel()
        source.waiting!!.complete(Unit)
        runCurrent()
        assertEquals(UpdateState(), controller.state.value)
        source.waiting = null
        controller.check()
        runCurrent()
        source.waiting = CompletableDeferred()
        controller.download()
        runCurrent()
        assertEquals(5L, controller.state.value.received)
        controller.cancel()
        source.waiting!!.complete(Unit)
        runCurrent()
        assertEquals(UpdateState(), controller.state.value)
        assertNull(controller.takeInstallRequest())
    }
}
