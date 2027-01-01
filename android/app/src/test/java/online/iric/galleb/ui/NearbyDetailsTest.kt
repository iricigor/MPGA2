package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NearbyDetailsTest {
    private val states = mutableMapOf<String, DetailsState>()
    private val order get() = states.keys.toList()

    /** @property answer completes the photos, or fails with a problem. */
    private class Request(val photoIds: List<String>, val time: Long, val answer: CompletableDeferred<Problem?> = CompletableDeferred())

    private val requests = mutableListOf<Request>()

    /** Whether the gallery service answers, but the photos stay as they are. */
    private var isUseless = false

    private fun photos(size: Int) = repeat(size) { states["p$it"] = DetailsState.Missing }
    private fun ids(vararg ranges: IntProgression) = ranges.flatMap { range -> range.map { "p$it" } }

    private fun TestScope.nearby() = NearbyDetails(
        backgroundScope,
        photo = { id -> states[id]?.let { Photo(id, "", editVersion = 1, details = it) } },
    ) { photoIds ->
        val request = Request(photoIds, currentTime).also { requests += it }
        request.answer.await()?.let { throw GalleryException(it) }
        if (!isUseless) photoIds.forEach { states[it] = DetailsState.Complete }
    }

    private fun TestScope.answer(number: Int, problem: Problem? = null) {
        requests[number].answer.complete(problem)
        runCurrent()
    }

    private fun asked() = requests.map { it.photoIds }
    private fun thumbnail(id: String) = PhotoImage("a", id, PhotoVariant.Thumbnail, version = "1")

    @Test
    fun `asks for what is near, and then for the photos around it`() = runTest {
        photos(300)
        val nearby = nearby()
        nearby.near(ids(100..129, 130..160, 70..99, 0..0, 299..299), order)
        runCurrent()
        assertEquals(listOf(ids(100..149), ids(150..160, 70..99, 0..0, 299..299, 161..167)), asked().map { it.take(50) })
        answer(0)
        answer(1)
        assertEquals(2, requests.size)

        nearby.near(ids(110..169, 0..0, 299..299), order)
        runCurrent()
        answer(2)
        assertEquals(ids(168..217), asked()[2])
        nearby.near(ids(60..120, 0..0, 299..299), order)
        runCurrent()
        assertEquals(ids(60..69, 59 downTo 20), asked()[3])
    }

    @Test
    fun `keeps to two requests, and goes on with what is near by then`() = runTest {
        photos(1000)
        val nearby = nearby()
        nearby.near(ids(0..119), order)
        runCurrent()
        for (first in 10..590 step 20) {
            nearby.near(ids(first..first + 99), order)
            runCurrent()
        }
        nearby.near(ids(800..899, 0..0, 999..999), order)
        runCurrent()
        assertEquals(listOf(ids(0..49), ids(50..99)), asked())

        answer(0)
        assertEquals(ids(800..849), asked().drop(2).single())
        // An action completed the others meanwhile.
        ids(850..899).forEach { states[it] = DetailsState.Complete }
        answer(1)
        assertEquals(ids(999 downTo 950), asked().drop(3).single())

        nearby.close()
        answer(2)
        answer(3)
        nearby.near(ids(500..510), order)
        runCurrent()
        assertEquals(4, requests.size)
    }

    @Test
    fun `waits longer and longer after failures`() = runTest {
        photos(200)
        nearby().near(ids(0..99), order)
        runCurrent()
        for (pause in listOf(2, 5, 15, 60, 60)) {
            val before = requests.size
            repeat(2) { answer(before - 2 + it, Problem.Offline) }
            val start = currentTime
            advanceTimeBy(pause * 1000L + 1)
            assertEquals(listOf(ids(0..49), ids(50..99)), asked().drop(before))
            assertEquals(listOf(pause * 1000L, pause * 1000L), requests.drop(before).map { it.time - start })
        }
        val before = requests.size
        answer(before - 2)
        val start = currentTime
        answer(before - 1, Problem.Offline)
        advanceTimeBy(60_000)
        assertEquals(listOf(ids(50..99)), asked().drop(before))
        assertEquals(start + 2000, requests.last().time)
    }

    @Test
    fun `does not ask again and again for photos that stay incomplete`() = runTest {
        photos(3)
        isUseless = true
        val nearby = nearby()
        nearby.near(ids(1..1), order)
        runCurrent()
        answer(0)
        nearby.near(ids(0..2), order)
        runCurrent()
        assertEquals(listOf(listOf("p1", "p2", "p0")), asked())

        isUseless = false
        nearby.renew()
        runCurrent()
        answer(1)
        states["p1"] = DetailsState.Outdated
        nearby.renew()
        runCurrent()
        assertEquals(listOf(ids(0..2), listOf("p1")), asked().drop(1))
    }

    @Test
    fun `a thumbnail waits for the details of its photo`() = runTest {
        photos(60)
        val nearby = nearby()
        var arrived = 0
        fun wait(vararg images: PhotoImage) = images.forEach { launch { nearby.await(it); arrived++ } }
        nearby.near(ids(0..4), order)
        // Pictures that come from somewhere else have no reason to wait: covers, other albums and complete photos.
        states["p59"] = DetailsState.Complete
        wait(thumbnail("p1").copy(version = "cover-1"), thumbnail("other"), thumbnail("p59"))
        runCurrent()
        assertEquals(3, arrived)

        wait(thumbnail("p1"), thumbnail("p58"), thumbnail("p58"))
        runCurrent()
        assertEquals(listOf(ids(0..49), ids(58..58, 57 downTo 50)), asked().map { it.distinct() })
        assertEquals(3, arrived)
        answer(0)
        assertEquals(4, arrived)
        answer(1)
        assertEquals(6, arrived)
    }

    @Test
    fun `a thumbnail does not wait for nothing`() = runTest {
        photos(3)
        val nearby = nearby()
        var arrived = 0
        fun wait(id: String) = launch { nearby.await(thumbnail(id)); arrived++ }.also { runCurrent() }
        wait("p0")
        answer(0, Problem.Offline)
        assertEquals(1, arrived)
        wait("p0")
        assertEquals(2, arrived)

        advanceTimeBy(2001)
        nearby.near(ids(0..0), order)
        wait("p1")
        assertEquals(2, arrived)
        // An action completed the photo, or the photo left the album.
        states["p1"] = DetailsState.Complete
        nearby.renew()
        runCurrent()
        assertEquals(3, arrived)
        wait("p2")
        states -= "p2"
        nearby.renew()
        runCurrent()
        assertEquals(4, arrived)
        wait("p0")
        assertEquals(4, arrived)
        nearby.close()
        runCurrent()
        assertEquals(5, arrived)
        wait("p0")
        assertEquals(6, arrived)
    }
}
