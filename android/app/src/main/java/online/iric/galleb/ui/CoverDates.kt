package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo

/** Looks up the cover photos of albums that have no date, because these tell when the photos were taken. */
class CoverDates(private val scope: CoroutineScope, private val load: suspend (albumId: String, photoId: String) -> Photo) {
    private val _found = MutableStateFlow(emptyMap<String, Photo>())

    /** The covers by the id of their album. */
    val found: StateFlow<Map<String, Photo>> = _found.asStateFlow()
    private val running = mutableSetOf<Pair<String, String>>()
    private val slots = Semaphore(4)

    fun find(albums: List<Album>) {
        for (album in albums) {
            val details = album.details ?: continue
            val cover = details.coverPhotoId ?: continue
            val key = album.id to cover
            if (details.date != null || found.value[album.id]?.id == cover || !running.add(key)) continue
            scope.launch {
                try {
                    val photo = slots.withPermit { load(album.id, cover) }
                    _found.update { it + (album.id to photo) }
                } catch (_: GalleryException) {
                    // The album keeps its less precise date, and the next time the albums load this tries again.
                } finally {
                    running -= key
                }
            }
        }
    }

    /** Looks the cover of an album up again, after the dates of its photos changed. */
    fun forget(albumId: String) = _found.update { it - albumId }
}

fun Album.withCover(covers: Map<String, Photo>): Album {
    val cover = covers[id] ?: return this
    return if (details == null || cover.id != details.coverPhotoId) this else copy(details = details.copy(cover = cover))
}