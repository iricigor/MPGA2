package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.supervisorScope
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoVariant

/** @property photos null until they are loaded, and always for a user who is not a member of the album. */
data class AlbumPage(val album: Album, val photos: List<Photo>?) {
    private val byId by lazy(LazyThreadSafetyMode.NONE) { photos.orEmpty().associateBy { it.id } }

    fun photo(id: String): Photo? = byId[id]
}

/**
 * An album with its photos. The details of a photo follow when somebody looks at it or does something with it, unless the
 * gallery service is too old for that. Use it on the main thread only.
 *
 * @param known what the list of albums already told about this album.
 * @param pictures shows the thumbnails. The details bring the links to them.
 */
class AlbumPhotos(
    scope: CoroutineScope,
    private val api: GallerySource,
    private val albumId: String,
    known: Album?,
    private val pictures: PatientReader,
) {
    private val details: DetailsLoader = DetailsLoader(scope, { page.state.value.data }, { page.amend(it) }) { photoIds ->
        api.detailedPhotos(albumId, photoIds).map { detailed ->
            detailed.photo.also { photo ->
                detailed.thumbnail?.let { pictures.keep(photo.image(albumId, PhotoVariant.Thumbnail), it) }
            }
        }
    }
    val page: Loader<AlbumPage> = Loader(scope, known?.let { AlbumPage(it, null) }, ::read)

    /** Completes what is near the screen, in the grid or in the viewer, whichever is shown. */
    val nearby = NearbyDetails(scope, { page.state.value.data?.photo(it) }) { complete(it) }

    init {
        pictures.add(nearby)
    }

    /** Completes these photos, or all of the album. See [DetailsLoader.load]. */
    suspend fun complete(photoIds: List<String>? = null): List<Photo> = details.load(photoIds)

    /** Shows a change of a photo that the gallery service already keeps. */
    fun change(photoId: String, change: (Photo) -> Photo) {
        details.changed(photoId)
        val changePage = { page: AlbumPage -> page.copy(photos = page.photos?.map { if (it.id == photoId) change(it) else it }) }
        // The short list would not undo it, so there is no need to ask for the list again.
        if (hasList()) page.amend(changePage) else page.update(changePage)
    }

    fun close() = pictures.remove(nearby)

    private fun hasList() = (page.state.value.data?.album?.details?.photoList ?: 0) > 0

    private suspend fun read(show: (AlbumPage) -> Unit): AlbumPage {
        val (album, listed) = supervisorScope {
            // If this fails, the album itself tells better why it can't be opened.
            val early = if (hasList()) async { api.photoList(albumId) } else null
            val album = api.album(albumId)
            val listSize = album.details?.photoList
            if (listSize != null) show(AlbumPage(album, page.state.value.data?.photos))
            if (listSize == null || listSize == 0) early?.cancel()
            album to when (listSize) {
                null -> null
                0 -> api.photos(albumId)
                else -> early?.await() ?: api.photoList(albumId)
            }
        }
        // From here on nothing waits, so that no details can arrive before the page is shown.
        nearby.renew()
        return AlbumPage(album, listed?.let { details.renew(it, page.state.value.data?.photos.orEmpty()) })
    }
}
