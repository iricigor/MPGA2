package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import online.iric.galleb.gallery.BulkResult
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoOutcome
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.SkipReason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class BulkControllerTest {
    private val bulk = BulkController(CoroutineScope(Dispatchers.Unconfined))
    private var refreshed = 0

    @Test
    fun `adds a retry to what was done before`() {
        var isBroken = true
        val job = BulkJob(BulkAction.Delete, refresh = { refreshed++ }) { onCleanup ->
            { ids ->
                if (isBroken && ids == listOf("b")) throw GalleryException(Problem.Offline)
                if (ids == listOf("a")) onCleanup()
                ids.associateWith { PhotoOutcome.Done }
            }
        }
        val skipped = mapOf(SkipReason.Forbidden to 2)
        bulk.start(job, listOf("a", "b", "c"), skipped)
        assertEquals(BulkResult(done = 2, skipped, left = listOf("b"), problem = Problem.Offline), bulk.state.value?.result)

        isBroken = false
        bulk.retry()
        assertEquals(BulkState(job, total = 1, settled = 1, needsCleanup = true, result = BulkResult(done = 3, skipped)), bulk.state.value)
        assertEquals(2, refreshed)
        bulk.close()
        assertNull(bulk.state.value)
    }

    @Test
    fun `stops between two requests and does one job at a time`() {
        val answer = CompletableDeferred<Unit>()
        val job = BulkJob(BulkAction.Move, size = 2, refresh = { refreshed++ }) {
            { ids -> answer.await(); ids.associateWith { PhotoOutcome.Done } }
        }
        bulk.start(job, listOf("a", "b", "c"))
        bulk.start(BulkJob(BulkAction.Tag, refresh = {}) { error("Another job is running.") }, listOf("x"))
        bulk.stop()
        bulk.close()
        assertNotNull("A running job cannot be closed", bulk.state.value)
        answer.complete(Unit)
        assertEquals(BulkResult(done = 2, left = listOf("c"), isStopped = true), bulk.state.value?.result)
        assertEquals(1, refreshed)
    }
}
