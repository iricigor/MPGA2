package online.iric.galleb.gallery

import kotlin.coroutines.EmptyCoroutineContext
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.UploadNews.Event
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Mostly the same cases as in `tests/upload-progress.test.ts`. */
@OptIn(ExperimentalCoroutinesApi::class)
class UploadProgressTest {
    private val alps = Album("a", "Alps", AlbumDetails(Role.Contributor, "", "", null, 0, null))

    /**
     * The real queue over a connection that sends [speed] bytes per second, to a server that works on each photo for
     * [work] seconds.
     */
    private inner class Import(
        private val test: TestScope, var speed: Double = 1000.0, most: Int = 3, private val work: (index: Int) -> Double = { 1.0 },
    ) {
        private inner class Sending(val upload: FakeGallery.Upload) {
            var sent = 0.0
            var workLeft = work(upload.index)
        }

        val gallery = FakeGallery()
        private val sending = mutableListOf<Sending>()
        private var slept = 0L
        private val clock = { test.testScheduler.currentTime + slept }
        val queue = UploadQueue(
            test.backgroundScope, gallery, changed = {}, lostAccess = {}, UploadMemory(100_000_000),
            UploadLimit(most, clock), UploadMeter(clock), EmptyCoroutineContext,
        )
        val progress get() = queue.progress.value
        val now get() = clock() / 1000.0

        init {
            gallery.onUpload = { sending += Sending(gallery.uploads.last()) }
        }

        fun add(photos: List<ChosenPhoto>): List<String> {
            val before = queue.items.value.size
            queue.enqueue(alps, photos)
            test.runCurrent()
            return queue.items.value.drop(before).map(UploadItem::id)
        }

        fun upload(name: String) = gallery.uploads.last { it.name == name }

        fun pass(seconds: Double) = repeat((seconds * 10).roundToInt()) {
            test.advanceTimeBy(100)
            test.runCurrent()
            val (incomplete, complete) = sending.partition { it.sent < it.upload.size }
            for (one in incomplete) {
                one.sent += speed / 10 / incomplete.size
                one.upload.sent(one.sent.roundToInt().coerceAtMost(one.upload.size).toLong())
            }
            for (one in complete) {
                one.workLeft -= 0.1
                if (one.workLeft > 0.01) continue
                sending -= one
                one.upload.succeed()
            }
            test.runCurrent()
        }

        fun sleep(seconds: Int) {
            slept += 1000L * seconds
        }

        /** Uploads everything, and tells what was shown on the way with the minutes that were really left. */
        fun watch(): List<Shown> {
            val seen = mutableListOf<Pair<Double, UploadPace>>()
            while (progress.active > 0) {
                assertTrue("It never ends: $progress", now < 3600)
                pass(0.5)
                progress.pace?.let { seen += now to it }
            }
            return seen.map { (at, pace) -> Shown(at, pace.minutesLeft, (now - at) / 60, pace.bytesPerSecond) }
        }
    }

    private data class Shown(val at: Double, val minutesLeft: Int, val reallyLeft: Double, val speed: Double)

    /** Whether each time was about right. */
    private fun assertClose(name: String, seen: List<Shown>) {
        for (shown in seen) {
            assertTrue("$name: $shown", abs(shown.minutesLeft - shown.reallyLeft) <= max(1.1, shown.reallyLeft / 4))
        }
    }

    private fun assertNeverLonger(name: String, seen: List<Shown>) =
        assertTrue("$name: ${seen.map(Shown::minutesLeft)}", seen.zipWithNext().all { (before, after) -> after.minutesLeft <= before.minutesLeft })

    private fun photos(total: Int, first: Int = 0, isHeic: (Int) -> Boolean = { false }, size: (Int) -> Int = { 1000 }) =
        List(total) { ChosenPhoto("${first + it}", first + it, isHeic(it), size(it)) }

    @Test
    fun `the size of a photo counts once, however often it is sent`() = runTest {
        with(Import(this)) {
            fun state() = progress.run { "$sentBytes of $bytes bytes, $finished finished, $failed failed" }
            val (first) = add(listOf(ChosenPhoto("a", 1, size = 1000), ChosenPhoto("b", 2, size = 2000), ChosenPhoto("c", 3, size = 3000)))
            assertEquals("0 of 6000 bytes, 0 finished, 0 failed", state())
            upload("a").sent(600)
            upload("b").sent(500)
            advanceTimeBy(501)
            assertEquals("1100 of 6000 bytes, 0 finished, 0 failed", state())

            upload("b").fail(Problem.Offline)
            advanceTimeBy(501)
            assertEquals("An automatic retry starts from zero", "600 of 6000 bytes, 0 finished, 0 failed", state())
            upload("a").fail(Problem.Failed(507, "The gallery is full."))
            advanceTimeBy(2000)
            repeat(2) {
                upload("a").fail(Problem.Failed(507, "The gallery is full."))
                advanceTimeBy(2000)
            }
            upload("b").sent(2000)
            runCurrent()
            assertEquals("The server still works on a photo that is sent", listOf(1, 1), listOf(progress.uploading, progress.processing))
            upload("b").succeed()
            runCurrent()
            assertEquals("2000 of 6000 bytes, 2 finished, 1 failed", state())

            queue.retry(listOf(first))
            assertEquals("A retried photo is no additional one", "2000 of 6000 bytes, 1 finished, 0 failed", state())
            runCurrent()
            upload("a").succeed()
            upload("c").succeed()
            runCurrent()
            assertEquals("6000 of 6000 bytes, 3 finished, 0 failed", state())
        }
    }

    @Test
    fun `a retry after everything else is done counts only this photo`() = runTest {
        with(Import(this)) {
            val (first) = add(photos(2) { 2000 })
            repeat(3) {
                upload("0").fail(Problem.Offline)
                advanceTimeBy(1100)
            }
            upload("1").succeed()
            runCurrent()
            assertEquals(UploadProgress(total = 2, finished = 2, failed = 1, bytes = 4000, sentBytes = 2000), progress)
            queue.retry(listOf(first))
            assertEquals(UploadProgress(total = 1, active = 1, bytes = 2000, isPreparing = true), progress)
        }
    }

    @Test
    fun `duplicates leave the totals when they are set aside, and come back when they are uploaded after all`() = runTest {
        with(Import(this)) {
            fun state() = progress.run { "$total of $bytes bytes, $active active, $duplicates duplicates" }
            val photos = listOf(5000, 2000, 3000, 4000).mapIndexed { index, size -> ChosenPhoto("$index", index, size = size) }
            photos.drop(1).forEach { gallery.know("a", it) }
            val (_, b, c, d, copy) = add(photos + ChosenPhoto("Copy", 0, size = 5000))
            assertEquals("The copy waits for its original", "2 of 10000 bytes, 2 active, 3 duplicates", state())
            queue.uploadAnyway(listOf(b))
            assertEquals("3 of 12000 bytes, 3 active, 2 duplicates", state())
            queue.skip(listOf(c), restore = false)
            assertEquals("3 of 12000 bytes, 3 active, 2 duplicates", state())
            pass(20.0)
            assertEquals("2 of 7000 bytes, 0 active, 3 duplicates", state())

            queue.uploadAnyway(listOf(d))
            assertEquals("Only the copy still waits for its review", "1 of 4000 bytes, 1 active, 1 duplicates", state())
            pass(20.0)
            queue.skip(listOf(copy), restore = false)
            assertEquals("1 of 4000 bytes, 0 active, 1 duplicates", state())
        }
    }

    @Test
    fun `selections count together until all are done`() = runTest {
        with(Import(this)) {
            fun state() = progress.run { "$finished of $total, $bytes bytes, large: $isLarge" }
            add(photos(15))
            pass(8.5)
            assertEquals("6 of 15, 15000 bytes, large: false", state())
            add(photos(10, first = 15) { 2000 })
            assertEquals("6 of 25, 35000 bytes, large: true", state())
            pass(60.0)
            add(photos(2, first = 25))
            assertEquals("0 of 2, 2000 bytes, large: false", state())
        }
    }

    @Test
    fun `there is no total as long as a size is unknown`() = runTest {
        with(Import(this, speed = 2000.0)) {
            add(photos(20) + List(30) { ChosenPhoto("Unknown $it", 100 + it, size = 3000, told = null) })
            assertNull(progress.bytes)
            pass(20.0)
            assertNull(progress.bytes)
            assertTrue("$progress", progress.sentBytes in 10_000..30_000)
            assertNotNull(progress.pace)
            watch()
            assertEquals(UploadProgress(total = 50, finished = 50, bytes = 110_000, sentBytes = 110_000, isLarge = true), progress.copy(pace = null))
        }
    }

    @Test
    fun `only a large queue has a pace, after 10 photos and 15 seconds`() {
        for ((total, speed) in listOf(20 to 1000.0, 21 to 1000.0, 30 to 250.0)) runTest {
            with(Import(this, speed)) {
                add(photos(total))
                while (progress.active > 0) {
                    pass(0.5)
                    val isExpected = total > 20 && progress.finished >= 10 && now >= 15
                    assertEquals("${progress.finished} of $total after $now s", isExpected, progress.pace != null)
                }
            }
        }
    }

    @Test
    fun `a queue stays large when many of its photos are duplicates`() = runTest {
        with(Import(this)) {
            val photos = photos(40)
            photos.take(20).forEach { gallery.know("a", it) }
            add(photos)
            pass(16.0)
            assertEquals(20, progress.total)
            assertNotNull(progress.pace)
        }
    }

    @Test
    fun `speed and time remaining are close to the truth and do not jump around`() {
        // Mostly sending, mostly processing, both, and slow. The first 50 photos are duplicates that wait for their review.
        for ((speed, work) in listOf(2000.0 to 1.0, 50_000.0 to 6.0, 4000.0 to 3.0, 300.0 to 0.5)) runTest {
            with(Import(this, speed) { work }) {
                val name = "$speed bytes per second, $work seconds of work"
                val photos = photos(200) { 1000 + it * 7919 % 6000 }
                photos.take(50).forEach { gallery.know("a", it) }
                add(photos)
                val seen = watch()
                assertEquals(150, progress.total)
                assertClose(name, seen)
                assertNeverLonger(name, seen)
                val real = progress.sentBytes / now
                assertTrue("$name: $real, $seen", seen.all { abs(it.speed - real) < real / 3 })
                val changes = seen.zipWithNext().count { (before, after) -> before.speed != after.speed }
                assertTrue("$name: $changes changes of the speed", changes < 10)
            }
        }
    }

    @Test
    fun `HEIC photos that are left over at the end count for the time remaining`() = runTest {
        // The server needs much longer for them, and works on one at a time.
        with(Import(this, speed = 50_000.0, most = 5) { if (it % 3 == 0) 12.0 else 3.0 }) {
            add(photos(180, isHeic = { it % 3 == 0 }) { 1000 + it * 7919 % 6000 })
            val seen = watch()
            assertTrue("$seen", seen.first().reallyLeft > 11)
            assertClose("HEIC", seen)
        }
    }

    @Test
    fun `the time remaining only gets shorter while the number of simultaneous uploads grows`() = runTest {
        with(Import(this, speed = 50_000.0, most = 5) { 6.0 }) {
            add(photos(200))
            assertNeverLonger("Five at a time", watch())
        }
    }

    @Test
    fun `the time remaining follows a connection that gets slower`() = runTest {
        with(Import(this, speed = 4000.0)) {
            add(photos(600) { 2000 })
            pass(60.0)
            assertTrue("$progress", progress.pace?.minutesLeft in 7..8)
            speed = 1000.0
            pass(180.0)
            val shown = checkNotNull(progress.pace).minutesLeft
            val really = watch().first().reallyLeft
            assertTrue("$shown instead of $really minutes", abs(shown - really) <= 2)
        }
    }

    @Test
    fun `a phone that was asleep does not slow down the pace`() = runTest {
        with(Import(this, speed = 2000.0)) {
            add(photos(200) { 2000 })
            pass(60.0)
            val before = checkNotNull(progress.pace)
            sleep(3600)
            pass(1.0)
            val after = checkNotNull(progress.pace)
            assertTrue("$before, $after", abs(after.bytesPerSecond - before.bytesPerSecond) < before.bytesPerSecond / 5)
            assertTrue("$before, $after", abs(after.minutesLeft - before.minutesLeft) <= 1)
        }
    }

    @Test
    fun `only the start, the first failure, each quarter and the end are read aloud`() = runTest {
        with(Import(this)) {
            val news = mutableListOf<String>()
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                queue.news.filterNotNull().collect { news += "${it.event} ${it.progress.finished}/${it.progress.total}" }
            }
            fun broken(name: String, seconds: Int) = ChosenPhoto(name, name.hashCode()) {
                delay(1000L * seconds)
                rejectUpload("Broken")
            }
            add(photos(12) + broken("Broken", 3) + broken("Broken too", 1))
            watch()
            assertEquals(
                listOf("Preparing 0/14", "Uploading 0/14", "Failure 1/14", "Quarter 4/14", "Quarter 7/14", "Quarter 11/14", "Finished 14/14"),
                news,
            )
            news.clear()
            add(listOf(broken("Broken from the start", 0)) + photos(4, first = 20))
            watch()
            assertEquals("The start tells of the failure", listOf("Preparing 0/5", "Uploading 1/5", "Finished 5/5"), news)
        }
    }
}
