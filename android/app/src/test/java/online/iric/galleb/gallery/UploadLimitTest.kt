package online.iric.galleb.gallery

import java.io.InterruptedIOException
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.math.ceil
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as in `tests/upload-limit.test.ts`, with at most as many uploads as the app really allows. */
class UploadLimitTest {
    /** What the photos of an import meet. All sizes are in kilobytes, so a byte of a test photo stands for 1,000. */
    private class Conditions(
        /** How much of [speed] a single upload gets at most. This is why more of them can be faster. */
        val share: Double = Double.MAX_VALUE,
        /** For how many seconds the server works on each photo. */
        val work: Double = 2.0,
        /** What the server answers in the end, if it didn't store the photo. */
        val problem: (at: Double, photo: Int) -> Problem? = { _, _ -> null },
        /** Whether the app is not on the screen, so that Android cuts its connections. */
        val away: (at: Double) -> Boolean = { false },
        /** Kilobytes per second that the connection sends in total, after so many seconds. */
        val speed: (at: Double) -> Double,
    )

    /** @property numbers how many photos could upload at once, and since which second. */
    private data class Import(val seconds: Double, val timeouts: Int, val failed: Int, val numbers: List<Pair<Double, Int>>) {
        val allowed get() = numbers.map { it.second }
    }

    /** Photos of 2 to 8 MB, always the same ones. */
    private fun photos(total: Int, isHeic: (Int) -> Boolean = { false }): List<ChosenPhoto> {
        var state = 1L
        return List(total) {
            state = state * 48_271 % 2_147_483_647
            ChosenPhoto("$it", it, isHeic(it), size = (2000 + state % 6000).toInt())
        }
    }

    /** Imports photos with the real queue over a simulated connection. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun import(photos: List<ChosenPhoto>, conditions: Conditions, memory: UploadMemory = UploadMemory(100_000_000)): Import {
        class Sending(val upload: FakeGallery.Upload, var left: Double, var work: Double, val since: Long)

        lateinit var import: Import
        runTest {
            val gallery = FakeGallery()
            val sending = mutableListOf<Sending>()
            val limit = UploadLimit { testScheduler.currentTime }
            val numbers = mutableListOf(0.0 to limit.allowed)
            var timeouts = 0
            gallery.onUpload = {
                val upload = gallery.uploads.last()
                sending += Sending(upload, upload.size.toDouble(), 1000 * conditions.work, testScheduler.currentTime)
                assertTrue(sending.size <= limit.allowed)
                assertTrue("One HEIC at a time", sending.count { photos[it.upload.index].isHeic } <= 1)
            }
            val queue = UploadQueue(
                backgroundScope, gallery, changed = {}, lostAccess = {}, memory, limit,
                UploadMeter { testScheduler.currentTime }, EmptyCoroutineContext,
            )
            queue.enqueue(Album("a", "Alps", AlbumDetails(Role.Contributor, "", "", null, 0, null)), photos)
            runCurrent()
            while (queue.progress.value.active > 0) {
                val start = testScheduler.currentTime
                assertTrue(limit.allowed in 1..MOST_UPLOADS)
                if (limit.allowed != numbers.last().second) numbers += start / 1000.0 to limit.allowed
                val isAway = conditions.away(start / 1000.0)
                queue.setShown(!isAway)
                if (isAway) {
                    sending.forEach { it.upload.fail(Problem.Offline) }
                    sending.clear()
                    runCurrent()
                }
                val rate = minOf(conditions.share, conditions.speed(start / 1000.0) / sending.count { it.left > 0 }) / 1000
                val step = ceil(sending.minOfOrNull {
                    minOf(if (it.left > 0) it.left / rate else it.work, (it.since + UPLOAD_TIMEOUT - start).toDouble())
                }?.coerceAtMost(500.0) ?: 500.0).toLong()
                advanceTimeBy(step)
                runCurrent()
                val now = testScheduler.currentTime
                // An upload that has just begun after a pause didn't send anything yet.
                for (one in sending.filter { it.since < now }) {
                    if (one.left > 0) one.left -= rate * step else one.work -= step
                    val isTooLate = now - one.since >= UPLOAD_TIMEOUT
                    if (!isTooLate && (one.left > 0 || one.work > 0)) continue
                    sending -= one
                    val problem = conditions.problem(now / 1000.0, one.upload.index)
                    when {
                        isTooLate -> {
                            timeouts++
                            one.upload.fail(Problem.Offline, InterruptedIOException("timeout"))
                        }
                        problem != null -> one.upload.fail(problem)
                        else -> one.upload.succeed()
                    }
                }
                runCurrent()
            }
            import = Import(testScheduler.currentTime / 1000.0, timeouts, queue.progress.value.failed, numbers)
        }
        return import
    }

    /** It isn't full with five uploads, because each one gets only a part of it. */
    private fun fast(work: Double = 2.0, problem: (Double, Int) -> Problem? = { _, _ -> null }) =
        Conditions(share = 1000.0, work, problem) { 100_000.0 }

    @Test
    fun `on a fast connection the number rises step by step, as far as it may`() {
        val photos = photos(300)
        val import = import(photos, fast())
        assertEquals("$import", listOf(3, 4, 5), import.allowed)
        assertTrue("$import", import.numbers.zipWithNext().all { (before, after) -> after.first - before.first >= 15 })
        val withThree = photos.sumOf { it.size / 1000.0 + 2 } / 3
        assertTrue("$import, and $withThree s with three at a time", import.seconds < 0.7 * withThree)
    }

    @Test
    fun `the number settles where one more makes no real difference`() {
        // Two uploads fill this connection.
        val import = import(photos(600), Conditions(share = 1000.0, work = 0.5) { 1800.0 })
        assertTrue("$import", import.numbers.size > 8)
        assertEquals("$import", List(import.numbers.size) { 3 + it % 2 }, import.allowed)
        for ((back, again) in import.numbers.drop(2).chunked(2).filter { it.size == 2 }) {
            assertTrue("One more is tried only a minute after going back: $import", again.first - back.first >= 60)
        }
    }

    @Test
    fun `the number falls while the server is busy, and rises again afterwards`() {
        val busy = Problem.Failed(503, "Try again later.")
        val import = import(photos(400), fast { at, _ -> busy.takeIf { at > 100 && at < 250 } })
        val (during, others) = import.numbers.partition { it.first > 100 && it.first < 250 }
        assertEquals("$import", listOf(4, 3, 2, 1), during.map { it.second })
        assertTrue("Photos that fail together count once", during.zipWithNext().all { (before, after) -> after.first - before.first >= 15 })
        val afterwards = others.filter { it.first > 250 }
        assertEquals("$import", listOf(2, 3, 4, 5), afterwards.map { it.second })
        assertTrue("$import", afterwards.first().first > 300)
        assertTrue("$import", import.failed < 25)
    }

    @Test
    fun `photos that cannot be stored don't make the number fall`() {
        val import = import(photos(300), fast { _, photo -> Problem.Failed(415, "The photo is corrupt.").takeIf { photo % 2 == 1 } })
        assertEquals(150, import.failed)
        assertEquals("$import", listOf(3, 4, 5), import.allowed)
    }

    @Test
    fun `breaks don't make the number fall`() {
        val import = import(photos(400), Conditions(share = 1000.0, away = { at -> at % 40 in 30.0..33.0 }) { 100_000.0 })
        assertEquals("$import", listOf(3, 4, 5), import.allowed)
        assertEquals(0, import.failed)
    }

    @Test
    fun `on a slow connection no photo fails, and little time is lost`() {
        // With three at a time, only photos of up to 7 MB would make it in time at 120 kB/s, and of up to 3.6 MB at 60 kB/s.
        for ((speed, total, mostTimeouts) in listOf(
            Triple(600, 100, 0), Triple(250, 60, 0), Triple(150, 60, 0), Triple(120, 40, 1), Triple(60, 30, 3),
        )) {
            val photos = photos(total)
            val import = import(photos, Conditions { speed.toDouble() })
            assertEquals("$speed kB/s: $import", 0, import.failed)
            assertTrue("$speed kB/s: $import", import.timeouts <= mostTimeouts)
            assertTrue("$speed kB/s: $import", import.seconds < 1.1 * photos.sumOf { it.size } / speed)
        }
        for (speed in listOf(400.0, 80.0)) {
            val import = import(photos(100), Conditions(share = 1000.0) { at -> if (at < 60) 10_000.0 else speed })
            assertEquals("$speed kB/s after a fast start: $import", 0, import.failed)
        }
    }

    @Test
    fun `one HEIC at a time leaves the rest of the limit to other photos`() {
        val mixed = import(photos(300) { it % 4 == 0 }, fast())
        assertEquals("$mixed", listOf(3, 4, 5), mixed.allowed)
        assertEquals("Nothing can be learned here about more uploads", listOf(3), import(photos(40) { true }, fast(work = 10.0)).allowed)
    }

    @Test
    fun `the number stays the same when there is only memory for fewer photos`() {
        assertEquals(listOf(3), import(photos(200), fast(), UploadMemory(11_000)).allowed)
    }

    @Test
    fun `the maximum depends on the memory for the app, up to the maximum of the web`() {
        val megabytes = listOf(16L, 64L, 96L, 128L, 192L, 512L)
        assertEquals(listOf(1, 2, 4, 5, 5, 5), megabytes.map { UploadMemory(it * 1024 * 1024 / 5 * 2).mostUploads })
    }
}
