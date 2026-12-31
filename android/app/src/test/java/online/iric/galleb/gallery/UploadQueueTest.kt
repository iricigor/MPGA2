package online.iric.galleb.gallery

import java.io.InterruptedIOException
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.UploadStage.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UploadQueueTest {
    private val alps = Album("a", "Alps", AlbumDetails(Role.Contributor, "", "", null, 0, null))
    private val baltic = alps.copy(id = "b", title = "Baltic")
    private val busy = Problem.Failed(503, "Try again later.")
    private var gallery = FakeGallery()
    /** The albums that were loaded again. */
    private val changed = mutableListOf<String>()
    private var lost = 0

    private fun TestScope.queue(memory: UploadMemory = UploadMemory(100_000_000), most: Int = 3) = UploadQueue(
        backgroundScope, gallery, changed = { changed += it }, lostAccess = { lost++ },
        memory, UploadLimit(most) { testScheduler.currentTime }, UploadMeter { testScheduler.currentTime }, EmptyCoroutineContext,
    )

    private val UploadQueue.stages get() = items.value.map(UploadItem::stage)
    private val UploadQueue.ids get() = items.value.map(UploadItem::id)

    @Test
    fun `the first photos upload while almost all others are still unread`() = runTest {
        gallery = FakeGallery(time = 1000).apply { questionTime = 200 }
        val order = mutableListOf<Int>()
        var reading = 0
        val photos = List(1000) { index ->
            ChosenPhoto("$index.jpg", index) {
                order += index
                assertEquals("One is read at a time", 1, ++reading)
                delay(50)
                reading--
            }
        }
        var readAtFirst = 0
        gallery.onUpload = { if (gallery.uploads.size == 1) readAtFirst = order.size }
        val memory = UploadMemory(100_000_000)
        val queue = queue(memory)
        queue.enqueue(alps, photos)
        while (queue.progress.value.active > 0) {
            advanceTimeBy(100)
            val ahead = queue.stages.count { it == Checking || it == Waiting || it == Ready }
            assertTrue("$ahead are ready", ahead <= 12)
            assertTrue(gallery.uploads.size <= queue.progress.value.finished + 3)
        }
        assertTrue("$readAtFirst were read before the first upload", readAtFirst in 1..6)
        assertEquals("Each one is read once, in its turn", photos.indices.toList(), order)
        assertEquals(photos.indices.toList(), gallery.uploads.map { it.index })
        assertTrue("${gallery.questions.size} questions", gallery.questions.size < 250)
        assertTrue(queue.stages.all { it == Succeeded })
        assertEquals("The album is loaded again once, at the end", listOf("a"), changed)
        assertEquals(0, memory.used)
    }

    @Test
    fun `exact copies are set aside while all others upload`() = runTest {
        val photos = listOf(
            ChosenPhoto("Lake.jpg", 1), ChosenPhoto("Hut.jpg", 2), ChosenPhoto("New.jpg", 3), ChosenPhoto("Again.jpg", 3),
            ChosenPhoto("Other.jpg", 4),
        )
        val lake = gallery.know("a", photos[0], "IMG_1.jpg")
        val hut = gallery.know("a", photos[1], inBin = true)
        gallery.know("b", photos[4])
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        assertEquals(listOf(Duplicate, Duplicate, Uploading, Waiting, Uploading), queue.stages)
        gallery.uploads[1].succeed()
        runCurrent()
        assertEquals("Nobody is asked before the others are done", emptyList<UploadReview>(), uploadReviews(queue.items.value))
        assertEquals(emptyList<String>(), changed)

        gallery.uploads[0].succeed()
        runCurrent()
        assertEquals(listOf(Duplicate, Duplicate, Succeeded, Duplicate, Succeeded), queue.stages)
        val review = uploadReviews(queue.items.value).single()
        assertTrue(review.isAlbumDone)
        assertEquals("Alps", review.albumTitle)
        assertEquals(listOf(Match.Existing(lake), Match.Existing(hut), Match.Chosen("New.jpg")), review.duplicates.map { it.match })
        assertEquals(listOf(null, hut, null), review.duplicates.map { it.binned })
        assertEquals(listOf("a"), changed)
        assertEquals(List(5) { 1 }, photos.map { it.reads })
    }

    @Test
    fun `cancelling the review skips the duplicates, and restores and uploads nothing`() = runTest {
        val photos = listOf(ChosenPhoto("Lake.jpg", 1), ChosenPhoto("Hut.jpg", 2), ChosenPhoto("New.jpg", 3))
        gallery.know("a", photos[0])
        gallery.know("a", photos[1], inBin = true)
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        gallery.uploads.single().succeed()
        runCurrent()
        queue.skip(queue.ids, restore = false)
        assertEquals("The question is gone at once", listOf(Skipped, Skipped, Succeeded), queue.stages)
        runCurrent()
        assertEquals(ReviewResult(skipped = 2), queue.reviewed.value)
        assertEquals(emptyList<String>(), gallery.restored)
        assertEquals("What was uploaded stays", 1, gallery.uploads.size)
        assertEquals(listOf("a"), changed)
        queue.forgetReview()
        assertEquals(null, queue.reviewed.value)
    }

    @Test
    fun `skipping duplicates restores each photo in the recycle bin once`() = runTest {
        val photos = listOf(
            ChosenPhoto("Lake.jpg", 1), ChosenPhoto("Hut.jpg", 2), ChosenPhoto("Hut (1).jpg", 2), ChosenPhoto("Gone.jpg", 3),
        )
        gallery.know("a", photos[0])
        val hut = gallery.know("a", photos[1], inBin = true)
        val gone = gallery.know("a", photos[3], inBin = true)
        gallery.unrestorable += gone.id
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        assertEquals("Nothing was uploaded", emptyList<String>(), changed)
        queue.skip(queue.ids, restore = true)
        assertTrue(queue.stages.all { it == Skipped })
        runCurrent()
        assertEquals(listOf(hut.id, gone.id), gallery.restored)
        assertEquals(listOf(false, true, true, false), queue.items.value.map { it.isRestored })
        assertEquals(
            ReviewResult(1, listOf("Hut.jpg"), listOf("Gone.jpg" to Problem.Failed(404, "The photo does not exist."))),
            queue.reviewed.value,
        )
        assertEquals("The restored photo is shown", listOf("a"), changed)
        assertEquals(0, gallery.uploads.size)
    }

    @Test
    fun `duplicates can be uploaded anyway, each in its own place`() = runTest {
        val photos = listOf(ChosenPhoto("New.jpg", 1), ChosenPhoto("Lake.jpg", 2), ChosenPhoto("New (1).jpg", 1))
        gallery.know("a", photos[1])
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        gallery.uploads.single().succeed()
        runCurrent()
        val questions = gallery.questions.size
        queue.uploadAnyway(queue.ids)
        assertEquals("The question is gone at once", emptyList<UploadReview>(), uploadReviews(queue.items.value))
        runCurrent()
        assertEquals(listOf(0, 1, 2), gallery.uploads.map { it.index })
        assertEquals(1, gallery.uploads.distinctBy { it.batch }.size)
        gallery.uploads.drop(1).forEach { it.succeed() }
        runCurrent()
        assertEquals(List(3) { Succeeded }, queue.stages)
        assertEquals("Nobody is asked about them again", questions, gallery.questions.size)
        assertEquals("Until then they took up no memory", listOf(1, 2, 2), photos.map { it.reads })
        assertEquals(listOf("a", "a"), changed)
    }

    @Test
    fun `one review is about all selections of an album that are done`() = runTest {
        val lake = ChosenPhoto("Lake.jpg", 1)
        gallery.know("a", lake)
        gallery.know("b", lake)
        val queue = queue()
        queue.enqueue(alps, listOf(lake))
        queue.enqueue(baltic, listOf(lake))
        queue.enqueue(alps, listOf(lake, ChosenPhoto("New.jpg", 2)))
        runCurrent()
        fun reviews() = uploadReviews(queue.items.value).map { Triple(it.albumId, it.duplicates.size, it.isAlbumDone) }
        assertEquals(listOf(Triple("a", 1, false), Triple("b", 1, true)), reviews())
        gallery.uploads.single().succeed()
        runCurrent()
        assertEquals(listOf(Triple("a", 2, true), Triple("b", 1, true)), reviews())
    }

    @Test
    fun `a copy uploads instead of a photo that failed`() = runTest {
        val photos = listOf(ChosenPhoto("First.jpg", 1), ChosenPhoto("Copy.jpg", 1))
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        assertEquals(listOf(Uploading, Waiting), queue.stages)
        repeat(3) {
            gallery.uploads.last().fail(busy)
            advanceTimeBy(1000)
            runCurrent()
        }
        assertEquals(listOf(Failed, Uploading), queue.stages)
        assertEquals(listOf(0, 0, 0, 1), gallery.uploads.map { it.index })
        gallery.uploads.last().succeed()
        runCurrent()

        queue.retry(queue.ids)
        runCurrent()
        assertEquals("By now it is a duplicate itself", listOf(Duplicate, Succeeded), queue.stages)
        assertEquals(Match.Chosen("Copy.jpg"), queue.items.value.first().match)
        assertEquals(4, gallery.uploads.size)
    }

    @Test
    fun `photos upload without a question when the gallery cannot look for duplicates`() = runTest {
        val lake = ChosenPhoto("Lake.jpg", 1)
        gallery.know("a", lake)
        gallery.questionProblem = Problem.Offline
        val queue = queue()
        queue.enqueue(alps, listOf(lake))
        runCurrent()
        assertEquals(listOf(Uploading), queue.stages)
    }

    @Test
    fun `photos can be added to any album while others upload`() = runTest {
        gallery = FakeGallery(time = 1000)
        val queue = queue()
        queue.enqueue(alps, List(10) { ChosenPhoto("$it", it) })
        advanceTimeBy(1500)
        queue.enqueue(baltic, List(5) { ChosenPhoto("$it", it) })
        advanceTimeBy(10_000)
        assertEquals(List(10) { "a" to it } + List(5) { "b" to it }, gallery.uploads.map { it.albumId to it.index })
        assertEquals(2, gallery.uploads.distinctBy { it.batch }.size)
        assertEquals(UploadProgress(total = 15, finished = 15, bytes = 15_000, sentBytes = 15_000), queue.progress.value)
        assertEquals(listOf("a", "b"), changed)
    }

    @Test
    fun `a failure that may be gone soon is tried again twice, and later by hand`() = runTest {
        val photos = listOf(ChosenPhoto("First.jpg", 1), ChosenPhoto("Second.jpg", 2))
        val queue = queue(most = 1)
        queue.enqueue(alps, photos)
        runCurrent()
        for (pause in listOf(500L, 1000L)) {
            val attempts = gallery.uploads.size
            gallery.uploads.last().fail(busy)
            advanceTimeBy(pause)
            assertEquals("No other photo takes its place", listOf(Ready, Ready), queue.stages)
            assertEquals(attempts, gallery.uploads.size)
            runCurrent()
            assertEquals(attempts + 1, gallery.uploads.size)
        }
        gallery.uploads.last().fail(busy)
        runCurrent()
        assertEquals(listOf(Failed, Uploading), queue.stages)
        assertEquals(busy, queue.items.value.first().problem)
        assertTrue(queue.items.value.first().canRetry)
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf("a"), changed)

        queue.retry(queue.ids)
        queue.retry(queue.ids)
        runCurrent()
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Succeeded), queue.stages)
        assertEquals("It stays the same photo", listOf(0, 0, 0, 1, 0), gallery.uploads.map { it.index })
        assertEquals(1, gallery.uploads.distinctBy { it.batch }.size)
        assertEquals(listOf(2, 1), photos.map { it.reads })
        assertEquals(listOf("a", "a"), changed)
    }

    @Test
    fun `a break costs no photo an attempt`() = runTest {
        val queue = queue()
        queue.enqueue(alps, List(5) { ChosenPhoto("$it", it) })
        runCurrent()
        queue.setShown(false)
        gallery.uploads[0].fail(Problem.Offline, InterruptedIOException("timeout"))
        gallery.uploads[1].fail(Problem.Offline)
        gallery.uploads[2].fail(Problem.Offline)
        advanceTimeBy(3_600_000)
        assertEquals("No other photo is tried meanwhile", 3, gallery.uploads.size)
        queue.setShown(true)
        advanceTimeBy(1000)
        assertEquals("All go on together", listOf(0, 1, 2, 0, 1, 2), gallery.uploads.map { it.index })
        assertEquals(List(5) { 0 }, queue.items.value.map(UploadItem::retries))

        queue.setShown(false)
        gallery.uploads[5].succeed()
        runCurrent()
        assertEquals("With a connection the uploads go on", 3, gallery.uploads.last().index)
        queue.setShown(true)
        // It can take until now to notice that the connection is gone.
        gallery.uploads[3].fail(Problem.Offline)
        gallery.uploads[4].fail(busy)
        gallery.uploads[6].fail(Problem.Offline)
        runCurrent()
        assertEquals("Only an answer counts", listOf(0, 1, 0, 0, 0), queue.items.value.map(UploadItem::retries))
        advanceTimeBy(1000)
        assertEquals(listOf(Uploading, Uploading, Succeeded, Ready, Ready), queue.stages)

        queue.setShown(false)
        gallery.uploads.takeLast(2).forEach { it.fail(Problem.Offline) }
        runCurrent()
        queue.clear()
        queue.setShown(true)
        advanceTimeBy(10_000)
        assertEquals("Signing out ends a break too", 9, gallery.uploads.size)
    }

    @Test
    fun `duplicates are found after a break that came in between`() = runTest {
        val lake = ChosenPhoto("Lake.jpg", 1)
        gallery.know("a", lake)
        gallery.questionProblem = Problem.Offline
        gallery.questionTime = 1000
        val queue = queue()
        queue.enqueue(alps, listOf(lake))
        runCurrent()
        queue.setShown(false)
        advanceTimeBy(60_000)
        assertEquals(1, gallery.questions.size)
        queue.setShown(true)
        advanceTimeBy(10_000)
        assertEquals("There is still no connection", listOf(Checking), queue.stages)
        gallery.questionProblem = null
        advanceTimeBy(3000)
        assertEquals(listOf(Duplicate), queue.stages)
        assertEquals("It is not read again", 1, lake.reads)
    }

    @Test
    fun `a break goes on until there is a connection, but not for long`() = runTest {
        val queue = queue()
        fun retries() = queue.items.value.map(UploadItem::retries)
        fun comeBackOffline() {
            queue.setShown(false)
            gallery.uploads.takeLast(3).forEach { it.fail(Problem.Offline) }
            gallery.onUpload = { throw GalleryException(Problem.Offline) }
            queue.setShown(true)
        }
        queue.enqueue(alps, List(6) { ChosenPhoto("$it", it) })
        runCurrent()
        comeBackOffline()
        advanceTimeBy(5000)
        gallery.onUpload = {}
        advanceTimeBy(1000)
        assertEquals(listOf(Uploading, Uploading, Uploading, Ready, Ready, Ready), queue.stages)
        assertEquals(List(6) { 0 }, retries())
        val (first, second) = gallery.uploads.takeLast(3)
        first.succeed()
        second.fail(Problem.Offline)
        runCurrent()
        assertEquals("The first answer ends the break", listOf(0, 1, 0, 0, 0, 0), retries())
        advanceTimeBy(1000)

        comeBackOffline()
        advanceTimeBy(14_900)
        assertEquals(listOf(0, 1, 0, 0, 0, 0), retries())
        advanceTimeBy(10_000)
        assertEquals(listOf(Succeeded) + List(5) { Failed }, queue.stages)
    }

    @Test
    fun `the time left is about the same after a break, however long it was`() = runTest {
        gallery = FakeGallery(time = 30_000)
        val queue = queue()
        fun assertTimeLeft() {
            val progress = queue.progress.value
            // Three photos upload at once.
            val minutes = progress.active * 10 / 60.0
            assertEquals("$progress", minutes, progress.pace!!.minutesLeft.toDouble(), 0.2 * minutes)
        }
        queue.enqueue(alps, List(200) { ChosenPhoto("$it", it) })
        advanceTimeBy(600_000)
        assertTimeLeft()
        queue.setShown(false)
        // Older versions of Android let the uploads go on, for example while the screen is off.
        advanceTimeBy(600_000)
        assertTimeLeft()
        gallery.uploads.takeLast(3).forEach { it.fail(Problem.Offline) }
        advanceTimeBy(3_600_000)
        assertEquals("Nothing goes on meanwhile", 0, queue.progress.value.uploading)
        queue.setShown(true)
        advanceTimeBy(5000)
        assertEquals(3, queue.progress.value.uploading)
        assertTimeLeft()
    }

    @Test
    fun `a photo that was stored although every answer got lost is not sent again`() = runTest {
        val queue = queue()
        queue.enqueue(alps, listOf(ChosenPhoto("Lake.jpg", 1)))
        runCurrent()
        repeat(3) {
            gallery.uploads.last().store()
            gallery.uploads.last().fail(Problem.Offline)
            advanceTimeBy(1000)
            runCurrent()
        }
        assertEquals(listOf(Failed), queue.stages)
        changed.clear()
        queue.retry(queue.ids)
        runCurrent()
        assertEquals("It is no duplicate of itself", listOf(Succeeded), queue.stages)
        assertEquals(3, gallery.uploads.size)
        assertEquals("The album may not show it yet", listOf("a"), changed)
    }

    @Test
    fun `a photo that cannot be used fails alone and is not tried again`() = runTest {
        val huge = ChosenPhoto("Huge.jpg", 1, told = MAX_PHOTO_BYTES + 1L)
        val text = object : UploadSource {
            override suspend fun facts() = UploadFacts("notes.txt", 5, false)
            override suspend fun read(facts: UploadFacts) = UploadFile("notes.txt", "notes".toByteArray())
        }
        val hidden = ChosenPhoto("Hidden.jpg", 2) { rejectUpload("This photo has no GPS coordinates.") }
        val queue = queue()
        queue.enqueue(alps, listOf(huge, text, hidden, ChosenPhoto("Broken.jpg", 3), ChosenPhoto("Good.jpg", 4)))
        runCurrent()
        gallery.uploads[0].fail(Problem.Failed(415, "The photo is corrupt."))
        gallery.uploads[1].succeed()
        advanceTimeBy(5000)
        assertEquals(listOf(Failed, Failed, Failed, Failed, Succeeded), queue.stages)
        assertEquals(
            listOf(
                TOO_LARGE, "Choose a still JPEG, PNG, WebP or HEIC photo.", "This photo has no GPS coordinates.", "The photo is corrupt.",
                null,
            ),
            queue.items.value.map { (it.problem as Problem.Failed?)?.message },
        )
        assertEquals("Nobody needs to read it", 0, huge.reads)
        queue.retry(queue.ids)
        runCurrent()
        assertEquals(2, gallery.uploads.size)
    }

    @Test
    fun `HEIC photos upload one at a time while others go past them`() = runTest {
        val photos = List(6) { ChosenPhoto("$it", it, isHeic = it < 3) }
        val queue = queue()
        queue.enqueue(alps, photos)
        runCurrent()
        assertEquals(listOf(Uploading, Ready, Queued, Uploading, Uploading, Ready), queue.stages)
        assertEquals("Only the next one is read", listOf(1, 1, 0, 1, 1, 1), photos.map { it.reads })

        fun upload(name: String) = gallery.uploads.last { it.name == name }
        upload("0").fail(busy)
        upload("3").succeed()
        upload("4").succeed()
        advanceTimeBy(500)
        assertEquals("The first one still counts", listOf(Ready, Ready, Queued, Succeeded, Succeeded, Uploading), queue.stages)
        runCurrent()
        assertEquals(Uploading, queue.stages.first())
        upload("0").succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Uploading, Ready), queue.stages.take(3))
    }

    @Test
    fun `fewer photos upload at once after a timeout`() = runTest {
        val queue = queue()
        queue.enqueue(alps, List(10) { ChosenPhoto("$it", it) })
        runCurrent()
        assertEquals(3, gallery.uploads.size)
        gallery.uploads[0].fail(Problem.Offline, InterruptedIOException("timeout"))
        gallery.uploads[1].succeed()
        gallery.uploads[2].succeed()
        advanceTimeBy(10_000)
        assertEquals(listOf(0, 1, 2, 0), gallery.uploads.map { it.index })
    }

    @Test
    fun `sent bytes are counted, and from zero for each attempt`() = runTest {
        val queue = queue()
        queue.enqueue(alps, listOf(ChosenPhoto("Lake", 1, size = 4000), ChosenPhoto("Hut", 2)))
        runCurrent()
        val first = gallery.uploads[0]
        first.sent(1000)
        advanceTimeBy(501)
        assertEquals(1000L, queue.progress.value.sentBytes)
        assertEquals(mapOf(queue.ids[0] to 25, queue.ids[1] to 0), queue.progress.value.percent)
        first.sent(4000)
        runCurrent()
        assertEquals(listOf(Processing, Uploading), queue.stages)
        assertEquals(4000L, queue.progress.value.sentBytes)

        first.fail(busy)
        runCurrent()
        assertEquals(0L, queue.progress.value.sentBytes)
        advanceTimeBy(501)
        first.sent(4000)
        runCurrent()
        assertEquals("That was the first attempt", listOf(Uploading, Uploading), queue.stages)
        assertEquals(5000L, queue.progress.value.bytes)
    }

    @Test
    fun `photos are read only when there is room for them`() = runTest {
        gallery = FakeGallery(time = 1000)
        val memory = UploadMemory(5000)
        val photos = List(40) { ChosenPhoto("$it", it, isHeic = it % 5 == 0, size = 1000 + 100 * (it % 7)) }
        val queue = queue(memory)
        queue.enqueue(alps, photos)
        while (queue.progress.value.active > 0) {
            advanceTimeBy(100)
            assertTrue("${memory.used} bytes are used", memory.used <= 5000)
        }
        assertTrue(queue.stages.all { it == Succeeded })
        assertTrue(photos.all { it.reads == 1 })
        assertEquals(0L, memory.used)
    }

    @Test
    fun `a photo that is larger than all of the room uploads alone`() = runTest {
        val queue = queue(UploadMemory(3000))
        queue.enqueue(alps, listOf(ChosenPhoto("Small", 1), ChosenPhoto("Large", 2, size = 5000), ChosenPhoto("Last", 3)))
        runCurrent()
        assertEquals("Nothing overtakes it", listOf(Uploading, Queued, Queued), queue.stages)
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Uploading, Queued), queue.stages)
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Succeeded, Uploading), queue.stages)
    }

    @Test
    fun `a size that is missing or wrong is found out by reading`() = runTest {
        val memory = UploadMemory(100_000_000)
        val used = mutableListOf<Long>()
        val queue = queue(memory)
        queue.enqueue(alps, listOf(
            ChosenPhoto("Unknown", 1, told = null) {
                used += memory.used
                delay(1000)
            },
            ChosenPhoto("Wrong", 2, told = 900) { used += memory.used },
        ))
        runCurrent()
        assertEquals("There is no total to show", null, queue.progress.value.bytes)
        advanceTimeBy(1001)
        assertEquals("Without a size it may take up twice as much", listOf(50_000_000L, 1900L, 50_001_000L), used)
        assertEquals(listOf<Long?>(1000, 1000), queue.items.value.map { it.size })
        assertEquals(2000L, queue.progress.value.bytes)
        assertEquals(2000L, memory.used)
    }

    @Test
    fun `a photo for which there is no memory waits for the others, and fails if that does not help`() = runTest {
        var stages = { emptyList<UploadStage>() }
        val photos = listOf(
            ChosenPhoto("Small", 1),
            ChosenPhoto("Large", 2) { if (Succeeded !in stages()) throw OutOfMemoryError() },
            ChosenPhoto("Too large", 3) { throw OutOfMemoryError() },
            ChosenPhoto("Last", 4),
        )
        val queue = queue()
        stages = { queue.stages }
        queue.enqueue(alps, photos)
        runCurrent()
        assertEquals(listOf(Uploading, Queued, Queued, Queued), queue.stages)
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Uploading, Queued, Queued), queue.stages)
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(listOf(Succeeded, Succeeded, Failed, Uploading), queue.stages)
        assertTrue("There may be enough memory later", queue.items.value[2].canRetry)
        assertEquals(listOf(1, 2, 1, 1), photos.map { it.reads })
    }

    @Test
    fun `signing out stops all uploads and forgets the photos`() = runTest {
        val memory = UploadMemory(100_000_000)
        val queue = queue(memory)
        queue.enqueue(alps, List(10) { ChosenPhoto("$it", it) })
        runCurrent()
        assertEquals(3, gallery.uploads.size)
        gallery.uploads[0].fail(Problem.NoAccess)
        queue.clear()
        runCurrent()
        assertTrue(gallery.uploads.drop(1).all { it.isCancelled })
        assertEquals(emptyList<UploadItem>(), queue.items.value)
        assertEquals(UploadProgress(), queue.progress.value)
        assertEquals(0L, memory.used)
        gallery.uploads[1].sent(1000)
        advanceTimeBy(10_000)
        assertEquals(3, gallery.uploads.size)
        assertEquals("The problem does not matter any more", 0, lost)
        assertEquals(emptyList<String>(), changed)

        queue.enqueue(alps, List(4) { ChosenPhoto("$it", it) })
        runCurrent()
        assertEquals("As many as before", 6, gallery.uploads.size)
        gallery.uploads.drop(3).forEach { it.succeed() }
        runCurrent()
        gallery.uploads.last().succeed()
        runCurrent()
        assertEquals(List(4) { Succeeded }, queue.stages)
        assertEquals(listOf("a"), changed)
    }

    @Test
    fun `losing access stops everything, whatever finds it out`() = runTest {
        val photos = List(5) { ChosenPhoto("$it", it) }
        val hut = gallery.know("a", photos[4], inBin = true)
        val queue = queue()
        fun assertStopped(times: Int) {
            runCurrent()
            assertEquals(times, lost)
            assertEquals(emptyList<UploadItem>(), queue.items.value)
        }
        queue.enqueue(alps, photos)
        runCurrent()
        gallery.uploads[1].fail(Problem.NoAccess)
        assertStopped(1)
        assertTrue(gallery.uploads[0].isCancelled && gallery.uploads[2].isCancelled)

        gallery.questionProblem = Problem.SignedOut("The session has expired.")
        queue.enqueue(alps, photos)
        assertStopped(2)

        gallery.questionProblem = null
        gallery.accessProblem = Problem.NoAccess
        queue.enqueue(alps, listOf(photos[4]))
        runCurrent()
        assertEquals(hut, queue.items.value.single().binned)
        queue.skip(queue.ids, restore = true)
        assertStopped(3)
        assertEquals(emptyList<String>(), changed)
    }

    @Test
    fun `only those who may add photos can upload`() = runTest {
        val queue = queue()
        val reader = alps.copy(details = alps.details?.copy(role = Role.Reader))
        for (album in listOf(reader, alps.copy(details = null))) {
            assertThrows(GalleryException::class.java) { queue.enqueue(album, listOf(ChosenPhoto("Lake", 1))) }
        }
        queue.enqueue(alps, emptyList())
        runCurrent()
        assertFalse(queue.progress.value.isPreparing)
        assertEquals(emptyList<UploadItem>(), queue.items.value)
    }
}
