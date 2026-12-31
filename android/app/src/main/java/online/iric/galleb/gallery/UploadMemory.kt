package online.iric.galleb.gallery

/** Enough for almost every photo of a phone, so that this many can upload at the same time without waiting for memory. */
private const val ROOM_PER_UPLOAD = 10_000_000L

/**
 * The part of the app's memory that chosen photos may take up. Each one is held completely from being read until it is
 * uploaded, so this also decides how many can upload at once.
 *
 * The rest stays free for the app itself, for its albums and for pictures that are being loaded.
 */
class UploadMemory(val size: Long = Runtime.getRuntime().maxMemory() / 5 * 2) {
    /** The most photos that may upload at once. The web's maximum also applies to phones with a lot of memory. */
    val mostUploads = (size / ROOM_PER_UPLOAD).coerceIn(1, MOST_UPLOADS.toLong()).toInt()

    var used = 0L
        private set

    /** Reserves room for a photo, if there is enough. One that needs more than there is gets it as the only photo. */
    fun take(bytes: Long): Boolean {
        if (used > 0 && used + bytes > size) return false
        used += bytes
        return true
    }

    fun give(bytes: Long) {
        used -= bytes
    }

    /** Corrects what a photo takes up, once it was read. */
    fun change(from: Long, to: Long) {
        used += to - from
    }

    fun clear() {
        used = 0
    }
}
