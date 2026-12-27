package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.MediaUsage
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.StorageUsage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class StorageControllerTest {
    private val empty = MediaUsage(0, 0, 0, 0)
    private val usage = StorageUsage("2026-12-27T12:00:00Z", emptyList(), empty, empty, 1024)

    @Test
    fun `requires explicit permission and distinguishes an empty measurement`() = runTest {
        var calls = 0
        val storage = StorageController(this) { calls++; usage }
        storage.refresh().join()
        assertEquals(0, calls)
        storage.permit(true)
        storage.refresh().join()
        assertEquals(usage, storage.state.value.data)
        assertEquals(0L, storage.state.value.data?.blobs?.total)
        storage.permit(false)
        assertEquals(StorageState(), storage.state.value)
    }

    @Test
    fun `refresh clears old totals during loading and failures can retry`() = runTest {
        var problem: Problem? = null
        var next: CompletableDeferred<StorageUsage>? = null
        val storage = StorageController(this) {
            problem?.let { throw GalleryException(it) }
            next?.await() ?: usage
        }
        storage.permit(true)
        storage.refresh().join()
        next = CompletableDeferred()
        val request = storage.refresh()
        assertSame(request, storage.refresh())
        assertTrue(storage.state.value.loading)
        assertNull(storage.state.value.data)
        runCurrent()
        next.complete(usage.copy(tableEstimate = 2048))
        request.join()
        assertEquals(2048L, storage.state.value.data?.tableEstimate)
        for (failure in listOf(Problem.Offline, Problem.InvalidResponse, Problem.Failed(503, null))) {
            problem = failure
            storage.refresh().join()
            assertTrue(storage.state.value.allowed)
            assertFalse(storage.state.value.loading)
            assertNull(storage.state.value.data)
            assertEquals(failure, storage.state.value.problem)
        }
        problem = null
        next = null
        storage.refresh().join()
        assertEquals(usage, storage.state.value.data)
    }

    @Test
    fun `denial drops all privileged data and blocks further measurements`() = runTest {
        var problem: Problem? = null
        var calls = 0
        val storage = StorageController(this) {
            calls++
            problem?.let { throw GalleryException(it) }
            usage
        }
        for (denial in listOf(Problem.Failed(403, "Denied"), Problem.NoAccess, Problem.SignedOut(null))) {
            storage.permit(true)
            problem = null
            storage.refresh().join()
            problem = denial
            storage.refresh().join()
            assertFalse(storage.state.value.allowed)
            assertNull(storage.state.value.data)
            assertEquals(denial, storage.state.value.problem)
            val before = calls
            storage.refresh().join()
            assertEquals(before, calls)
        }
    }

    @Test
    fun `revoking account permission cancels in-flight measurement`() = runTest {
        val result = CompletableDeferred<StorageUsage>()
        val storage = StorageController(this) { result.await() }
        storage.permit(true)
        val request = storage.refresh()
        runCurrent()
        storage.permit(false)
        result.complete(usage)
        request.join()
        assertEquals(StorageState(), storage.state.value)
    }
}
