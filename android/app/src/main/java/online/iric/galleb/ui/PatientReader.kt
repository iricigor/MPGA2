package online.iric.galleb.ui

import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okio.BufferedSource
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.PhotoVariant

/** Lets thumbnails wait for the details of their photos, which bring the links to them. Otherwise each needs a request. */
class PatientReader(
    private val reader: PhotoReader,
    private val main: CoroutineContext = Dispatchers.Main.immediate,
) : PhotoReader by reader {
    /** What the open pages load. Only used on the main thread. */
    private val pages = mutableListOf<NearbyDetails>()

    fun add(page: NearbyDetails) {
        pages += page
    }

    fun remove(page: NearbyDetails) {
        pages -= page
        page.close()
    }

    override suspend fun read(image: PhotoImage): BufferedSource {
        if (image.variant == PhotoVariant.Thumbnail && !reader.knows(image)) withContext(main) {
            // The page that was opened last is on the screen, and another one below it may show the same album.
            for (page in pages.toList().asReversed()) {
                page.await(image)
                if (reader.knows(image)) break
            }
        }
        return reader.read(image)
    }
}
