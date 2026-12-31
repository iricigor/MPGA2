package online.iric.galleb.gallery

import java.io.InterruptedIOException
import java.util.UUID
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield

/** How often an upload is tried again by itself. */
const val MOST_RETRIES = 2
private const val RETRY_DELAY = 500L
/** For so many milliseconds after the app is back on the screen, its connection may still be missing. */
private const val LONGEST_RETURN = 15_000L
/** At most this many photos are ready before it is their turn. */
private const val LOOK_AHEAD = 12
/** How many photos are looked up in the gallery together. */
private const val CHECK_SIZE = 6
/** How often the sent bytes are counted, in milliseconds. */
private const val REFRESH = 500L
private const val NO_MEMORY = "This phone does not have enough free memory for this photo."

enum class UploadStage {
    Queued, Reading, Checking,
    /** An identical photo uploads first. */
    Waiting,
    Ready, Uploading, Processing,
    Succeeded,
    /** Set aside until somebody decides about it. */
    Duplicate,
    Skipped, Failed;

    val isActive get() = this < Succeeded
    val isUnderWay get() = this == Uploading || this == Processing
}

/**
 * A photo that was chosen since the gallery was opened.
 *
 * @property batch never changes, just like [index]. By both the server recognizes a photo that it has already stored.
 * @property name null until the phone has told it.
 * @property size null as long as it is not known.
 * @property match what a duplicate is identical to.
 * @property isRestored whether the identical photo was taken out of the recycle bin instead.
 */
data class UploadItem(
    val albumId: String, val albumTitle: String, val batch: String, val index: Int,
    val name: String? = null, val size: Long? = null, val isHeic: Boolean = false,
    val stage: UploadStage = UploadStage.Queued, val retries: Int = 0,
    val match: Match? = null, val isRestored: Boolean = false,
    val problem: Problem? = null, val canRetry: Boolean = false,
) {
    val id = "$batch-$index"

    /** The identical photo, if it is in the recycle bin. */
    val binned get() = (match as? Match.Existing)?.photo?.takeIf(KnownPhoto::inBin)
}

/**
 * Duplicates of one album that wait for a decision.
 *
 * @property isAlbumDone whether nothing else is being uploaded to this album.
 */
data class UploadReview(
    val albumId: String, val albumTitle: String, val duplicates: List<UploadItem>, val isAlbumDone: Boolean,
)

/** One review for each album, about all selections that have nothing else left to do. */
fun uploadReviews(items: List<UploadItem>): List<UploadReview> {
    val active = items.filter { it.stage.isActive }
    val batches = active.mapTo(HashSet(), UploadItem::batch)
    val albums = active.mapTo(HashSet(), UploadItem::albumId)
    return items.filter { it.stage == UploadStage.Duplicate && it.batch !in batches }
        .groupBy(UploadItem::albumId)
        .map { (albumId, duplicates) ->
            UploadReview(albumId, duplicates.last().albumTitle, duplicates, isAlbumDone = albumId !in albums)
        }
}

/**
 * What became of duplicates that were not uploaded.
 *
 * @property restored the names of photos that were taken out of the recycle bin.
 * @property problems those that could not be, by name.
 */
data class ReviewResult(
    val skipped: Int, val restored: List<String> = emptyList(), val problems: List<Pair<String, Problem>> = emptyList(),
)

/**
 * Uploads chosen photos by the same rules as `src/upload-queue.ts` on the web. Each one is read, compared with the
 * gallery and uploaded in its turn, while others already upload. Exact copies are set aside until somebody decides about
 * them. Selections join the same queue, and all of it exists only in memory.
 *
 * A photo is read only once for all of this, and only when there is room for it. Everything here runs on the thread of
 * [scope], except for what [work] and the HTTP client do.
 *
 * @param changed runs when a selection has nothing left to do and any of its photos was sent.
 * @param lostAccess runs after the queue was cleared because the gallery does not accept the user any more.
 */
class UploadQueue(
    scope: CoroutineScope,
    private val api: GallerySource,
    private val changed: (albumId: String) -> Unit,
    private val lostAccess: () -> Unit,
    private val memory: UploadMemory = UploadMemory(),
    private val limit: UploadLimit = UploadLimit(memory.mostUploads),
    private val meter: UploadMeter = UploadMeter(),
    private val work: CoroutineContext = Dispatchers.Default,
) {
    private class Selection(val entries: List<Entry>) {
        var active = entries.size
        var wasSent = false
    }

    private class Entry(var item: UploadItem, val source: UploadSource) {
        lateinit var selection: Selection
        var facts: UploadFacts? = null
        var digest = ""
        /** Kept from being read until it is uploaded or set aside, with the memory that is reserved for it. */
        var file: UploadFile? = null
        var reserved = 0L
        /** There was not enough memory for it next to other photos. */
        var needsAll = false
        /** Somebody wants to upload it although it is a duplicate. */
        var isDecided = false
        var wasSent = false
        var attempt: Attempt? = null
        val stage get() = item.stage
    }

    private class Attempt(val upload: UploadLimit.Upload, val turn: Int) {
        /** Written by the HTTP client. */
        @Volatile var sent = 0L
    }

    private val jobs = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext.job))
    private val entries = ArrayList<Entry>()
    /** Everything that is not done yet, in the order of the uploads. */
    private val line = ArrayList<Entry>()
    /** Those that count as simultaneous uploads, also while one of them waits for its next attempt. */
    private val uploading = LinkedHashSet<Entry>()
    /** Albums with new photos that nobody was told about yet. */
    private val settled = LinkedHashSet<String>()
    private val reporter = UploadReporter()
    private var isReading = false
    private var isChecking = false
    private var hasChanged = false
    private var ticker: Job? = null
    private val isShown = MutableStateFlow(true)
    /** Goes up when the app leaves the screen, and when it is back. */
    private var turn = 0
    /** Whether the connection can be gone only because the app is not on the screen, or has just come back. */
    private var isBreak = false

    private val _items = MutableStateFlow<List<UploadItem>>(emptyList())
    /** All photos that were chosen since the gallery was opened. */
    val items = _items.asStateFlow()

    private val _progress = MutableStateFlow(UploadProgress())
    /** How far those photos are that are uploaded together. */
    val progress = _progress.asStateFlow()

    private val _news = MutableStateFlow<UploadNews?>(null)
    /** What was worth being read aloud last. */
    val news = _news.asStateFlow()

    private val _reviewed = MutableStateFlow<ReviewResult?>(null)
    /** How the last review ended, until [forgetReview]. */
    val reviewed = _reviewed.asStateFlow()

    /** Runs [block] after the current change is complete, also if the dispatcher would start it at once. */
    private fun launch(block: suspend () -> Unit) = jobs.launch {
        yield()
        block()
    }

    /** A problem can still arrive when it does not matter any more, because of [clear]. */
    private suspend fun ensureActive() = currentCoroutineContext().ensureActive()

    /**
     * Tells whether the app is on the screen. Android 15 and later cut its connections a few seconds after it left.
     * Whatever fails for lack of a connection during such a break is repeated when the app is back, as if it had never
     * been tried. A phone that slept can need some seconds until it has a connection again, so they belong to the break.
     */
    fun setShown(isShown: Boolean) {
        if (this.isShown.value == isShown) return
        this.isShown.value = isShown
        val current = ++turn
        isBreak = true
        if (isShown) launch {
            delay(LONGEST_RETURN)
            if (turn == current) isBreak = false
        }
    }

    /** Has to run after every answer, because it shows that there is a connection. */
    private fun endBreak() {
        if (isShown.value) isBreak = false
    }

    /** @param startedIn the [turn] in which the request began. */
    private fun isInterrupted(problem: Problem?, startedIn: Int) = problem == Problem.Offline && (isBreak || startedIn != turn)

    private suspend fun waitForReturn() {
        isShown.first { it }
        delay(RETRY_DELAY)
    }

    /** False while all photos wait for the app to be back. That time says nothing about how long they take. */
    private val isGoingOn get() = line.isNotEmpty() && (isShown.value || uploading.any { it.attempt != null })

    fun enqueue(album: Album, sources: List<UploadSource>) {
        if (album.details?.role?.canEdit != true) throw GalleryException(Problem.Failed(403, "You do not have upload permission."))
        if (sources.isEmpty()) return
        val batch = UUID.randomUUID().toString()
        val selection = Selection(sources.mapIndexed { index, source -> Entry(UploadItem(album.id, album.title, batch, index), source) })
        for (entry in selection.entries) entry.selection = selection
        entries += selection.entries
        line += selection.entries
        meter.add(selection.entries.map(Entry::item))
        hasChanged = true
        advance()
        launch { ask(selection) }
    }

    /** Tries failed photos again, before all others. */
    fun retry(ids: Collection<String>) = resume(find(ids, UploadStage.Failed).filter { it.item.canRetry })

    /** Uploads duplicates after all, before all others. */
    fun uploadAnyway(ids: Collection<String>) {
        val chosen = find(ids, UploadStage.Duplicate)
        for (entry in chosen) entry.isDecided = true
        resume(chosen)
    }

    /**
     * Leaves duplicates out.
     *
     * @param restore whether to take identical photos out of the recycle bin instead.
     */
    fun skip(ids: Collection<String>, restore: Boolean) {
        val chosen = find(ids, UploadStage.Duplicate)
        if (chosen.isEmpty()) return
        for (entry in chosen) set(entry, entry.item.copy(stage = UploadStage.Skipped))
        // Several chosen files can be identical to the same photo.
        val binned = if (restore) chosen.filter { it.item.binned != null }.groupBy { it.item.binned?.id } else emptyMap()
        val skipped = chosen.size - binned.values.sumOf { it.size }
        _reviewed.value = ReviewResult(skipped).takeIf { binned.isEmpty() }
        publish()
        if (binned.isNotEmpty()) launch { takeOut(binned.values, skipped) }
    }

    private suspend fun takeOut(binned: Collection<List<Entry>>, skipped: Int) {
        val restored = mutableListOf<String>()
        val problems = mutableListOf<Pair<String, Problem>>()
        for (copies in binned) {
            val item = copies.first().item
            val photo = checkNotNull(item.binned)
            try {
                api.restorePhoto(item.albumId, photo.id)
                for (entry in copies) set(entry, entry.item.copy(isRestored = true))
                restored += photo.name
            } catch (error: GalleryException) {
                ensureActive()
                if (error.problem.endsAccess) return stop()
                problems += photo.name to error.problem
            }
        }
        _reviewed.value = ReviewResult(skipped, restored, problems)
        publish()
        changed(binned.first().first().item.albumId)
    }

    fun forgetReview() {
        _reviewed.value = null
    }

    /** Stops everything and forgets all photos. */
    fun clear() {
        jobs.coroutineContext.cancelChildren()
        for (entry in uploading) {
            entry.attempt?.upload?.end(UploadResult.Rejected, largest = 0)
            entry.attempt = null
        }
        entries.clear()
        line.clear()
        uploading.clear()
        settled.clear()
        memory.clear()
        meter.clear()
        isReading = false
        isChecking = false
        isBreak = !isShown.value
        ticker = null
        hasChanged = true
        forgetReview()
        publish()
    }

    private fun stop() {
        clear()
        lostAccess()
    }

    private val Problem.endsAccess get() = this is Problem.NoAccess || this is Problem.SignedOut

    private fun find(ids: Collection<String>, stage: UploadStage): List<Entry> {
        val wanted = ids.toSet()
        return entries.filter { it.stage == stage && it.item.id in wanted }
    }

    private fun resume(chosen: List<Entry>) {
        meter.add(chosen.map(Entry::item))
        line.addAll(0, chosen)
        for (entry in chosen) {
            set(entry, entry.item.copy(stage = UploadStage.Queued, retries = 0, match = null, problem = null, canRetry = false))
        }
        advance()
    }

    /** Changes a photo, with everything that depends on its stage. */
    private fun set(entry: Entry, item: UploadItem) {
        val wasActive = entry.stage.isActive
        entry.item = item
        hasChanged = true
        when (item.stage) {
            UploadStage.Reading, UploadStage.Checking, UploadStage.Ready, UploadStage.Uploading, UploadStage.Processing -> Unit
            // Whatever waits for something else would take the room of photos that can upload. It is read again if needed.
            else -> {
                entry.file = null
                memory.give(entry.reserved)
                entry.reserved = 0
            }
        }
        meter.count(item, entry.attempt?.sent ?: 0)
        if (item.stage.isActive == wasActive) return
        val selection = entry.selection
        if (item.stage.isActive) {
            selection.active++
            return
        }
        line -= entry
        selection.active--
        if (selection.active == 0 && selection.wasSent) {
            selection.wasSent = false
            settled += item.albumId
        }
    }

    private fun fail(entry: Entry, problem: Problem, canRetry: Boolean = problem.isTemporary) =
        set(entry, entry.item.copy(stage = UploadStage.Failed, problem = problem, canRetry = canRetry))

    /** Starts what can start now, and tells what has changed. */
    private fun advance() {
        startUploads()
        readNext()
        checkNext()
        publish()
        val albums = settled.toList()
        settled.clear()
        albums.forEach(changed)
    }

    private fun publish() {
        if (hasChanged) _items.value = entries.map(Entry::item)
        hasChanged = false
        val now = meter.read()
        _progress.value = now
        reporter.news(now)?.let { _news.value = it }
        if (isGoingOn && ticker == null) ticker = launch {
            while (isGoingOn) {
                delay(REFRESH)
                for (entry in uploading) meter.count(entry.item, entry.attempt?.sent ?: 0)
                publish()
            }
            ticker = null
        }
    }

    /** Asks the phone about each photo, so that their sizes are known long before they are read. */
    private suspend fun ask(selection: Selection) {
        for (entry in selection.entries) {
            val facts = entry.source.facts()
            entry.facts = facts
            set(entry, entry.item.copy(name = facts.name, size = facts.size, isHeic = facts.isHeic))
            if (facts.size != null && facts.size > MAX_PHOTO_BYTES) fail(entry, Problem.Failed(400, TOO_LARGE))
            advance()
        }
    }

    private fun readNext() {
        if (isReading) return
        val ahead = line.filter { it.stage == UploadStage.Checking || it.stage == UploadStage.Waiting || it.stage == UploadStage.Ready }
        val (heics, others) = ahead.filter { it !in uploading }.partition { it.item.isHeic }
        if (others.size >= LOOK_AHEAD) return
        val heic = line.find { it.stage == UploadStage.Queued && it.item.isHeic }?.takeIf { canReadHeic(it, heics) }
        val next = line.find { it.stage == UploadStage.Queued && (!it.item.isHeic || it == heic) } ?: return
        // The phone may still have to tell about it.
        val facts = next.facts ?: return
        val room = roomFor(next)
        if (!memory.take(room)) return
        next.reserved = room
        isReading = true
        set(next, next.item.copy(stage = UploadStage.Reading))
        launch { read(next, facts) }
    }

    /** They upload one at a time. So only the next one is read, and only if it leaves enough room for other photos. */
    private fun canReadHeic(entry: Entry, ahead: List<Entry>): Boolean {
        if (ahead.size >= LOOK_AHEAD || ahead.any { it.file != null }) return false
        val current = uploading.find { it.item.isHeic } ?: return true
        return current.reserved + roomFor(entry) <= memory.size / 2
    }

    private fun roomFor(entry: Entry): Long {
        // While a file of an unknown size is read, it can take up twice as much.
        val room = entry.facts?.size ?: (2L * MAX_PHOTO_BYTES)
        return if (entry.needsAll) maxOf(room, memory.size) else room
    }

    private suspend fun read(entry: Entry, facts: UploadFacts) {
        try {
            val file = entry.source.read(facts)
            if (file == null) {
                entry.facts = facts.copy(size = null)
                set(entry, entry.item.copy(stage = UploadStage.Queued, size = null))
            } else {
                entry.digest = withContext(work) {
                    file.validate()
                    sha256(file.bytes)
                }
                keep(entry, file)
            }
        } catch (error: GalleryException) {
            ensureActive()
            fail(entry, error.problem)
        } catch (_: OutOfMemoryError) {
            ensureActive()
            if (memory.used > entry.reserved) {
                entry.needsAll = true
                set(entry, entry.item.copy(stage = UploadStage.Queued))
            } else {
                fail(entry, Problem.Failed(400, NO_MEMORY), canRetry = true)
            }
        }
        isReading = false
        advance()
    }

    private fun keep(entry: Entry, file: UploadFile) {
        val size = file.bytes.size.toLong()
        entry.file = file
        entry.facts = UploadFacts(file.name, size, file.isHeic)
        if (!entry.needsAll) {
            memory.change(entry.reserved, size)
            entry.reserved = size
        }
        val stage = if (entry.isDecided) UploadStage.Ready else UploadStage.Checking
        set(entry, entry.item.copy(name = file.name, size = size, isHeic = file.isHeic, stage = stage))
    }

    private fun checkNext() {
        if (isChecking) return
        val unchecked = line.filter { it.stage == UploadStage.Checking }
        val first = unchecked.firstOrNull() ?: return
        val isLast = !isReading && line.none { it.stage == UploadStage.Queued }
        if (unchecked.size < CHECK_SIZE && !isLast && unchecked.none(::isUrgent)) return
        isChecking = true
        val underWay = line.toList()
        launch { check(unchecked.filter { it.item.albumId == first.item.albumId }, underWay) }
    }

    /** Whether an upload could soon have to wait for the check of this photo. */
    private fun isUrgent(entry: Entry) = entry.wasSent || limit.allowed >
        line.count { it.stage == UploadStage.Ready && it !in uploading && it.item.isHeic == entry.item.isHeic }

    private suspend fun check(chosen: List<Entry>, underWay: List<Entry>) {
        val startedIn = turn
        val known = try {
            api.findPhotos(chosen.first().item.albumId, chosen.mapTo(LinkedHashSet(), Entry::digest))
        } catch (error: GalleryException) {
            ensureActive()
            if (error.problem.endsAccess) return stop()
            if (isInterrupted(error.problem, startedIn)) {
                waitForReturn()
                isChecking = false
                return advance()
            }
            // Duplicates can also be found later, on the page of the album. So this is no reason to stop an import.
            emptyList()
        }.associateBy(KnownPhoto::digest)
        endBreak()
        isChecking = false
        for (entry in chosen) if (entry.stage == UploadStage.Checking) decide(entry, known[entry.digest], underWay)
        advance()
    }

    private fun isCopy(entry: Entry, other: Entry) =
        entry != other && entry.digest.isNotEmpty() && entry.digest == other.digest && entry.item.albumId == other.item.albumId

    /** The ID of a stored photo ends with the batch and index it was uploaded with. */
    private fun isStored(photo: KnownPhoto, item: UploadItem) =
        !photo.inBin && photo.id.endsWith("${item.index.toString().padStart(9, '0')}-${item.batch}")

    /** @param underWay what was not done yet when the gallery was asked, so its answer may not contain it. */
    private fun decide(entry: Entry, photo: KnownPhoto?, underWay: List<Entry>) {
        val item = entry.item
        // An earlier attempt has stored it, only its answer was lost. The open album may not show it yet.
        if (photo != null && isStored(photo, item)) {
            entry.selection.wasSent = true
            return finish(entry, null)
        }
        val copy = (entry.selection.entries.asSequence() + underWay).find { it.stage == UploadStage.Succeeded && isCopy(it, entry) }
        set(entry, when {
            copy != null && photo?.inBin != true -> item.copy(stage = UploadStage.Duplicate, match = Match.Chosen(copy.item.name.orEmpty()))
            photo != null -> item.copy(stage = UploadStage.Duplicate, match = Match.Existing(photo))
            line.any { (it.stage == UploadStage.Ready || it.stage.isUnderWay) && isCopy(it, entry) } -> item.copy(stage = UploadStage.Waiting)
            else -> item.copy(stage = UploadStage.Ready)
        })
    }

    private fun startUploads() {
        for (entry in line) {
            if (uploading.size >= limit.allowed) return
            val file = entry.file
            if (entry.stage != UploadStage.Ready || entry in uploading || file == null) continue
            // The server needs a lot of memory for each of them.
            if (entry.item.isHeic && uploading.any { it.item.isHeic }) continue
            uploading += entry
            val attempt = Attempt(limit.start(file.bytes.size.toLong()), turn)
            entry.attempt = attempt
            entry.wasSent = true
            entry.selection.wasSent = true
            set(entry, entry.item.copy(stage = UploadStage.Uploading))
            launch { send(entry, file, attempt) }
        }
    }

    private suspend fun send(entry: Entry, file: UploadFile, attempt: Attempt) {
        val error = try {
            api.addPhoto(entry.item.albumId, entry.item.batch, entry.item.index, file) { sent ->
                attempt.sent = sent
                if (sent >= file.bytes.size) launch { process(entry, attempt) }
            }
            null
        } catch (error: GalleryException) {
            ensureActive()
            error
        }
        val problem = error?.problem
        if (problem?.endsAccess == true) return stop()
        val isInterrupted = isInterrupted(problem, attempt.turn)
        if (!isInterrupted) endBreak()
        val again = isInterrupted || problem?.isTemporary == true && entry.item.retries < MOST_RETRIES
        val retries = entry.item.retries + if (isInterrupted) 0 else 1
        val result = when {
            problem == null -> UploadResult.Stored
            isInterrupted -> UploadResult.Interrupted
            error.cause is InterruptedIOException -> UploadResult.TimedOut
            problem.isTemporary && entry.item.retries == 0 -> UploadResult.Unavailable
            else -> UploadResult.Rejected
        }
        entry.attempt = null
        if (again) set(entry, entry.item.copy(stage = UploadStage.Ready, retries = retries)) else finish(entry, problem)
        attempt.upload.end(result, largest = line.maxOfOrNull { it.item.size ?: MAX_PHOTO_BYTES.toLong() } ?: 0)
        if (again) {
            // It keeps its place among the simultaneous uploads, because the server needs the break.
            publish()
            if (isInterrupted) waitForReturn() else delay(RETRY_DELAY * retries)
        }
        uploading -= entry
        advance()
    }

    /** All bytes are sent, but the server still has to look at the photo. */
    private fun process(entry: Entry, attempt: Attempt) {
        if (entry.attempt != attempt || entry.stage != UploadStage.Uploading) return
        set(entry, entry.item.copy(stage = UploadStage.Processing))
        publish()
    }

    private fun finish(entry: Entry, problem: Problem?) {
        if (problem == null) set(entry, entry.item.copy(stage = UploadStage.Succeeded)) else fail(entry, problem)
        for (copy in line.filter { it.stage == UploadStage.Waiting && isCopy(it, entry) }) {
            // Without this photo, one of its copies is uploaded instead.
            set(copy, if (problem != null) copy.item.copy(stage = UploadStage.Queued)
                else copy.item.copy(stage = UploadStage.Duplicate, match = Match.Chosen(entry.item.name.orEmpty())))
        }
    }
}
