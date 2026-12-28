package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant

/** A deleted photo that can still be restored. */
data class BinnedPhoto(
    val photo: Photo,
    /** As an ISO instant. */
    val deletedAt: String,
    /** The name of the person who deleted it, or empty when that is not known. */
    val deletedBy: String,
    /** When it is removed for good, as an ISO instant. */
    val expiresAt: String,
)

/** The days until the photo is removed for good. The last day counts as one. */
fun BinnedPhoto.daysLeft(now: Instant = Instant.now()): Int {
    val left = Duration.between(now, Instant.parse(expiresAt)).toMillis()
    val day = Duration.ofDays(1).toMillis()
    return ((left + day - 1) / day).toInt().coerceAtLeast(1)
}
