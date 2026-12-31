package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl

/** Keeps the temporary photo links in memory, and replaces each one shortly before it expires. */
class PhotoLinks(
    private val fetch: suspend (PhotoImage) -> PhotoLink,
    private val now: () -> Instant = Instant::now,
) {
    private val links = ConcurrentHashMap<PhotoImage, PhotoLink>()

    fun keep(image: PhotoImage, link: PhotoLink) {
        links[image] = link
    }

    fun knows(image: PhotoImage) = known(image) != null

    /** @param fresh asks for a new link even though the known one should still work. */
    suspend fun url(image: PhotoImage, fresh: Boolean = false): HttpUrl {
        val known = if (fresh) null else known(image)
        // A new link is used even if it looks expired, because the clock of the phone may be wrong.
        return (known ?: fetch(image).also { links[image] = it }).url
    }

    private fun known(image: PhotoImage) = links[image]?.takeIf { it.expires > now() + SPARE_TIME }

    private companion object {
        /** Leaves enough time to start the download. */
        val SPARE_TIME: Duration = Duration.ofSeconds(30)
    }
}
