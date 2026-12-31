package online.iric.galleb.gallery

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Up to this many photos, a number of photos is all there is to know. */
private const val SMALL_QUEUE = 20
/** The first photos say too little about the others. */
private const val MIN_PHOTOS = 10
private const val MIN_SECONDS = 15
/** The pace is that of the last two minutes, and of ten photos when they took longer. */
private const val LOOK_BACK = 120
/** Over how many seconds a change of the pace is spread, because photos are often done several at a time. */
private const val SMOOTHING = 15
/** Longer without any change means that the phone was asleep. */
private const val LONGEST_GAP = 10.0
/** How many of the last HEIC photos tell how long the next one takes. */
private const val LAST_HEICS = 10

/** @property minutesLeft until everything is sent and processed. Zero when it takes less than a minute. */
data class UploadPace(val bytesPerSecond: Double, val photosPerMinute: Double, val minutesLeft: Int)

/**
 * How far the photos are.
 *
 * @property total duplicates are set aside, so they are none of the photos to upload.
 * @property finished uploaded or failed.
 * @property bytes the size of all photos to upload, or null while the size of one of them is not known.
 * @property sentBytes a photo that failed counts as not sent.
 * @property isPreparing whether no upload could start so far.
 * @property pace for large queues only, and not before enough photos are done.
 * @property percent how much is sent of each photo that is being sent, by its ID.
 */
data class UploadProgress(
    val total: Int = 0,
    val finished: Int = 0,
    val failed: Int = 0,
    val duplicates: Int = 0,
    val active: Int = 0,
    val uploading: Int = 0,
    val processing: Int = 0,
    val bytes: Long? = 0,
    val sentBytes: Long = 0,
    val isPreparing: Boolean = false,
    val isLarge: Boolean = false,
    val pace: UploadPace? = null,
    val percent: Map<String, Int> = emptyMap(),
)

/** Leaves out small changes, so that a number does not flicker. */
private fun steady(shown: Double?, value: Double): Double =
    if (shown != null && abs(value - shown) <= shown / 20) shown else value

/** Longer times are rounded more, and a new one is shown only when it is clearly reached. */
private fun steadyMinutes(shown: Int?, minutes: Double): Int {
    if (minutes < 1 || shown == 0 && minutes < 1.5) return 0
    val step = when {
        minutes < 10 -> 1
        minutes < 20 -> 2
        minutes < 60 -> 5
        minutes < 300 -> 15
        else -> 60
    }
    return if (shown != null && shown > 0 && abs(minutes - shown) <= 0.75 * step) shown else (minutes / step).roundToInt() * step
}

/**
 * Measures how far the photos of one or more selections are, mostly by the same rules as `src/upload-progress.ts` on the
 * web. Each change of a photo only replaces what this photo counted for before, so it takes the same time in a queue
 * of any length.
 *
 * @param now a time in milliseconds.
 */
class UploadMeter(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    /** @property since the second in which its stage began. */
    private class Counted(val item: UploadItem, sending: Long, val since: Double = 0.0) {
        val sent: Long = when (item.stage) {
            UploadStage.Uploading -> sending
            UploadStage.Processing, UploadStage.Succeeded -> item.size ?: 0
            else -> 0
        }
    }

    /** What happened since the first upload. */
    private data class Totals(
        /** Uploaded or failed. */
        val photos: Int = 0,
        /** All bytes that were sent, also those that had to be sent again. */
        val sent: Long = 0,
        /** Bytes that do not need to be sent any more. */
        val settled: Long = 0,
        val seconds: Double = 0.0,
        /** Seconds of each photo, so three photos that are sent for one second make three. */
        val sending: Double = 0.0,
        val processing: Double = 0.0,
        /** Without the time of the photos that are still being processed. */
        val processed: Double = 0.0,
    )

    /** The pace before it is rounded, with the seconds in total until everything is done. */
    private data class Smooth(val seconds: Double, val speed: Double, val rate: Double, val end: Double)

    private val counted = HashMap<String, Counted>()
    private val counts = IntArray(UploadStage.entries.size)
    private val percent = HashMap<String, Int>()
    private var active = 0
    private var bytes = 0L
    private var sentBytes = 0L
    private var failedBytes = 0L
    /** How many photos are still to be uploaded without anybody knowing their size, and how many as HEIC. */
    private var unknown = 0
    private var heics = 0

    private var hasBegun = false
    private var isLarge = false
    private var totals = Totals()
    /** The totals when each of the last photos was done. The pace is what happened since the first of them. */
    private val marks = ArrayDeque(listOf(totals))
    private var smooth: Smooth? = null
    private var shown: UploadPace? = null
    private var time = now()

    /** The HEIC photo under way, and since when. How many seconds the last ones took. */
    private var heic: String? = null
    private var heicSince = 0.0
    private val heicTimes = ArrayDeque<Double>()

    private val unsent get() = bytes - sentBytes - failedBytes

    private fun count(stage: UploadStage) = counts[stage.ordinal]

    private fun weigh(photo: Counted, sign: Int) {
        val item = photo.item
        counts[item.stage.ordinal] += sign
        if (item.stage.isActive) {
            active += sign
            if (item.size == null) unknown += sign
            if (item.isHeic) heics += sign
        }
        if (item.stage == UploadStage.Duplicate || item.stage == UploadStage.Skipped) return
        val size = item.size ?: 0
        bytes += sign * size
        sentBytes += sign * photo.sent
        if (item.stage == UploadStage.Failed) failedBytes += sign * size
    }

    /** Counts the time until now, from the first upload on and only while there is something to do. */
    private fun passTime() {
        val seconds = min((now() - time) / 1000.0, LONGEST_GAP)
        time = now()
        if (!hasBegun || active == 0) return
        totals = totals.copy(
            seconds = totals.seconds + seconds,
            sending = totals.sending + seconds * count(UploadStage.Uploading),
            processing = totals.processing + seconds * count(UploadStage.Processing),
        )
    }

    private fun remove(photos: List<Counted>) {
        for (photo in photos) {
            weigh(photo, -1)
            counted.remove(photo.item.id)
            percent.remove(photo.item.id)
        }
    }

    private fun startOver() {
        hasBegun = false
        isLarge = false
        totals = Totals()
        marks.clear()
        marks += totals
        smooth = null
        shown = null
        heic = null
        heicTimes.clear()
    }

    /** Counts these photos with those still under way, or starts over when there are none. Tells whether it did. */
    fun add(items: List<UploadItem>): Boolean {
        val isNew = active == 0
        if (isNew) {
            // Duplicates still wait for their review.
            remove(counted.values.filter { it.item.stage != UploadStage.Duplicate })
            startOver()
        }
        passTime()
        smooth = null
        for (item in items) {
            if (item.id in counted) continue
            val photo = Counted(item, sending = 0)
            counted[item.id] = photo
            weigh(photo, 1)
        }
        return isNew
    }

    /**
     * Follows a change of one photo. Photos that were not added are left out.
     *
     * @param sending how many of its bytes are sent, while it is being sent.
     */
    fun count(item: UploadItem, sending: Long) {
        val before = counted[item.id] ?: return
        passTime()
        val unsentBefore = unsent
        val isSameStage = item.stage == before.item.stage
        val photo = Counted(item, sending, since = if (isSameStage) before.since else totals.seconds)
        counted[item.id] = photo
        weigh(before, -1)
        weigh(photo, 1)
        if (item.stage == UploadStage.Uploading) percent[item.id] = (100 * sending / max(1L, item.size ?: 0)).toInt()
        else percent.remove(item.id)
        if (item.stage == UploadStage.Ready || item.stage.isUnderWay) hasBegun = true
        followHeic(item)
        if (!before.item.stage.isUnderWay) return
        val isDone = !item.stage.isActive
        val wasProcessed = before.item.stage == UploadStage.Processing && !isSameStage
        totals = totals.copy(
            photos = totals.photos + if (isDone) 1 else 0,
            sent = totals.sent + max(0, photo.sent - before.sent),
            // Negative for a new attempt, which has to send everything again.
            settled = totals.settled + unsentBefore - unsent,
            processed = totals.processed + if (wasProcessed) totals.seconds - before.since else 0.0,
        )
        if (!isDone) return
        marks += totals
        while (marks[1].seconds < totals.seconds - LOOK_BACK && totals.photos - marks[1].photos >= MIN_PHOTOS) marks.removeFirst()
    }

    private fun followHeic(item: UploadItem) {
        if (heic == null && item.isHeic && item.stage.isUnderWay) {
            heic = item.id
            heicSince = totals.seconds
        } else if (heic == item.id && !item.stage.isActive) {
            heic = null
            heicTimes += totals.seconds - heicSince
            if (heicTimes.size > LAST_HEICS) heicTimes.removeFirst()
        }
    }

    /**
     * The seconds until the last HEIC photo is done. They upload one at a time, so they can take longer than all others.
     *
     * @param usual how long a photo takes, for as long as no HEIC photo is done.
     */
    private fun heicSecondsLeft(usual: Double): Double {
        val each = if (heicTimes.isEmpty()) usual else heicTimes.average()
        return heics * each - if (heic == null) 0.0 else min(each, totals.seconds - heicSince)
    }

    private fun measurePace(): UploadPace? {
        if (!isLarge || totals.photos < MIN_PHOTOS || totals.seconds < MIN_SECONDS) return null
        val from = marks.first()
        val seconds = totals.seconds - from.seconds
        val photos = totals.photos - from.photos
        val sending = totals.sending - from.sending
        val processing = totals.processing - from.processing
        val known = counted.size - count(UploadStage.Duplicate) - count(UploadStage.Skipped) - unknown
        val guessed = unknown * bytes.toDouble() / max(1, known)
        // Sending takes its time for each byte, and processing for each photo. Some are partly processed already.
        val sendingLeft = sending * (unsent + guessed) / max(1, totals.settled - from.settled)
        val processingLeft =
            (totals.processed - from.processed) * active / photos - (totals.processing - totals.processed)
        val left = seconds / (if (sending + processing > 0) sending + processing else 1.0) *
            (sendingLeft + max(0.0, processingLeft))
        var next = Smooth(
            totals.seconds,
            speed = (totals.sent - from.sent) / seconds,
            rate = photos / seconds,
            end = totals.seconds + max(left, heicSecondsLeft((sending + processing) / photos)),
        )
        smooth?.let {
            val kept = exp((it.seconds - next.seconds) / SMOOTHING)
            next = next.copy(
                speed = next.speed + kept * (it.speed - next.speed),
                rate = next.rate + kept * (it.rate - next.rate),
                end = next.end + kept * (it.end - next.end),
            )
        }
        smooth = next
        return UploadPace(
            steady(shown?.bytesPerSecond, next.speed),
            steady(shown?.photosPerMinute, 60 * next.rate),
            steadyMinutes(shown?.minutesLeft, (next.end - next.seconds) / 60),
        )
    }

    fun clear() {
        remove(counted.values.toList())
        startOver()
    }

    /** What to show now. */
    fun read(): UploadProgress {
        passTime()
        val duplicates = count(UploadStage.Duplicate) + count(UploadStage.Skipped)
        val total = counted.size - duplicates
        // It stays large when many of its photos turn out to be duplicates.
        if (total > SMALL_QUEUE) isLarge = true
        shown = measurePace()
        return UploadProgress(
            total, finished = total - active, count(UploadStage.Failed), duplicates, active,
            count(UploadStage.Uploading), count(UploadStage.Processing),
            bytes = if (unknown > 0) null else bytes, sentBytes,
            isPreparing = active > 0 && active == total && !hasBegun, isLarge, shown, percent.toMap(),
        )
    }
}

/** Something that is worth being read aloud. News about every photo would be too much to listen to. */
data class UploadNews(val event: Event, val progress: UploadProgress) {
    enum class Event { Preparing, Uploading, Failure, Quarter, Finished }
}

/** Finds the news about photos that are uploaded together, the same as on the web. */
class UploadReporter {
    private var last: UploadNews.Event? = null
    private var toldFailure = false
    private var toldQuarters = 0

    fun news(progress: UploadProgress): UploadNews? {
        val now = when {
            progress.total + progress.duplicates == 0 -> null
            progress.active == 0 -> UploadNews.Event.Finished
            progress.isPreparing -> UploadNews.Event.Preparing
            else -> UploadNews.Event.Uploading
        }
        val quarters = 4 * progress.finished / max(1, progress.total)
        val event = when {
            now != last -> now
            now != UploadNews.Event.Uploading -> null
            progress.failed > 0 && !toldFailure -> UploadNews.Event.Failure
            progress.total >= MIN_PHOTOS && quarters > toldQuarters -> UploadNews.Event.Quarter
            else -> null
        }
        last = now
        if (event == null) return null
        if (event != UploadNews.Event.Quarter) toldFailure = progress.failed > 0
        if (event != UploadNews.Event.Failure) toldQuarters = quarters
        return UploadNews(event, progress)
    }
}
