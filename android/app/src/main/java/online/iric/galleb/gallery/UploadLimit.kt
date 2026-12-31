package online.iric.galleb.gallery

/** The most photos that upload at once, the same as on the web. More are hardly any faster. */
const val MOST_UPLOADS = 5

/** How many milliseconds sending and processing one photo may take. */
const val UPLOAD_TIMEOUT = 180_000L

/**
 * How an upload ended. [Unavailable] stands for every other reason that may be gone soon, like a busy server.
 * [Interrupted] is no reason at all, because the app was not on the screen.
 */
enum class UploadResult { Stored, TimedOut, Unavailable, Interrupted, Rejected }

private const val AT_FIRST = 3
/** For at least this long the speed is measured before one more upload is tried, and then with it. */
private const val TRIAL = 15_000L
/** The same after the number went down, or could not go any lower. */
private const val REST = 60_000L
/** Fewer photos per simultaneous upload say little, because their sizes differ. */
private const val ENOUGH_PHOTOS = 4
/** How much faster one more upload has to make all of them together. */
private const val WORTHWHILE = 1.1

/**
 * Finds out how many photos should upload at once, by the same rules as `src/upload-limit.ts` on the web. One more is
 * allowed for as long as that makes a real difference, and fewer when uploads fail for a reason that has nothing to do
 * with the photo.
 *
 * @param now a time in milliseconds. It may stand still while the phone sleeps, because nothing uploads then.
 */
class UploadLimit(private val most: Int = MOST_UPLOADS, private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
    /** How many photos may upload at once right now. */
    var allowed = minOf(AT_FIRST, most)
        private set
    private var underWay = 0
    /** Goes up with each change of the number, so that an upload knows whether it started before. */
    private var round = 0
    private var loweredIn = 0
    private var loweredAt: Long? = null
    /** The speed in bytes per millisecond before the latest upload was added, for as long as that is a trial. */
    private var before: Double? = null
    private var wait = TRIAL
    private var measured: Measurement? = null
    private var seen = now()

    /** What was stored since the measurement began. [load] is how many uploads were under way, multiplied by the time. */
    private class Measurement(val since: Long, var photos: Int = 0, var bytes: Long = 0, var load: Long = 0)

    private fun passTime() {
        val time = now()
        measured?.let { it.load += underWay * (time - seen) }
        seen = time
    }

    private fun measure() {
        measured = Measurement(seen)
    }

    private fun change(to: Int) {
        round++
        if (to <= allowed) {
            loweredIn = round
            loweredAt = seen
        }
        wait = if (to <= allowed) REST else TRIAL
        allowed = to
        measured = null
    }

    private fun judge(measurement: Measurement, largest: Long) {
        val time = (seen - measurement.since).toDouble()
        // With fewer uploads than allowed, because memory is short or the selection ends, there is nothing to compare.
        if (measurement.load / time < allowed - 0.5) return measure()
        val speed = measurement.bytes / time
        val slower = before
        if (slower != null && speed < slower * WORTHWHILE) {
            before = null
            return change(allowed - 1)
        }
        // More uploads make each one slower, and none of them may come near its time limit.
        val canGrow = allowed < most && largest * (allowed + 1) / speed <= UPLOAD_TIMEOUT / 2
        before = speed.takeIf { canGrow }
        if (canGrow) change(allowed + 1) else measure()
    }

    /** Tells that an upload starts. */
    fun start(size: Long) = Upload(size)

    inner class Upload internal constructor(private val size: Long) {
        private val startedIn: Int

        init {
            passTime()
            underWay++
            startedIn = round
        }

        /**
         * Tells once how the upload ended.
         *
         * @param largest the size of the largest photo that is left.
         */
        fun end(result: UploadResult, largest: Long) {
            passTime()
            underWay--
            when (result) {
                UploadResult.TimedOut, UploadResult.Unavailable -> {
                    // Uploads that were already under way don't tell whether the lower number is low enough.
                    if (startedIn < loweredIn || loweredAt?.let { seen - it < TRIAL } == true) return
                    before = null
                    // A photo has only a few attempts, and each timeout costs minutes.
                    change(maxOf(1, if (result == UploadResult.TimedOut) allowed / 2 else allowed - 1))
                }
                UploadResult.Stored -> {
                    val measurement = measured
                    if (measurement != null) {
                        measurement.photos++
                        measurement.bytes += size
                        if (seen - measurement.since >= wait && measurement.photos >= ENOUGH_PHOTOS * allowed) judge(measurement, largest)
                    } else if (startedIn == round) {
                        // What is stored earlier was still sent along with a different number of uploads.
                        measure()
                    }
                }
                // The break would make the measured speed too low.
                UploadResult.Interrupted -> measured = null
                UploadResult.Rejected -> Unit
            }
        }
    }
}
