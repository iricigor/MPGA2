package online.iric.galleb.ui

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LoaderTest {
    @Test
    fun `keeps old data only when the problem is temporary`() = runTest {
        var problem: Problem? = null
        val loader = Loader<String>(this) { problem?.let { throw GalleryException(it) } ?: "photos" }
        loader.refresh().join()
        assertEquals(Load("photos", attempt = 1), loader.state.value)

        problem = Problem.Failed(503, null)
        loader.refresh().join()
        assertEquals(Load("photos", problem, attempt = 2), loader.state.value)

        problem = Problem.NoAccess
        loader.refresh().join()
        assertEquals(Load(null, problem, attempt = 3), loader.state.value)
    }

    @Test
    fun `runs one request at a time, and shows its first part early`() = runTest {
        val loader = Loader<String>(this) { show ->
            show("album")
            delay(1.seconds)
            "album and photos"
        }
        val request = loader.refresh()
        assertSame(request, loader.refresh())
        runCurrent()
        assertEquals(Load("album", attempt = 1), loader.state.value)
        request.join()
        assertEquals(Load("album and photos", attempt = 1), loader.state.value)
    }

    @Test
    fun `mutation cancels an older read before refreshing`() = runTest {
        var calls = 0
        val loader = Loader<String>(this) {
            val number = ++calls
            delay(1.seconds)
            "read $number"
        }
        val old = loader.refresh()
        runCurrent()
        val fresh = loader.reload()
        assertEquals(true, old.isCancelled)
        fresh.join()
        assertEquals(Load("read 2", attempt = 2), loader.state.value)
    }

    @Test
    fun `only an update starts a running request again`() = runTest {
        val loader = Loader(this, "known") { delay(1.seconds); "read" }
        val request = loader.refresh()
        runCurrent()
        loader.amend { "$it better" }
        assertEquals(Load("known better", attempt = 1), loader.state.value)
        assertEquals(true, request.isActive)

        loader.update { "$it still" }
        assertEquals(Load("known better still", attempt = 2), loader.state.value)
        assertEquals(true, request.isCancelled)
        loader.refresh().join()
        assertEquals(Load("read", attempt = 2), loader.state.value)
    }
}
