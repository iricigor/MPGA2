package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoVariant

/**
 * @property photos null until they are loaded, and always for a user who is not a member of the album.
 * @property linked the photo that a link leads to, as long as there are no [photos].
 */
data class AlbumPage(val album: Album, val photos: List<Photo>?, val linked: Photo? = null) {
    private val byId by lazy(LazyThreadSafetyMode.NONE) { known.associateBy { it.id } }

    /** All photos that are loaded by now. */
    val known get() = photos ?: listOfNotNull(linked)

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
    private val scope: CoroutineScope,
    private val api: GallerySource,
    private val albumId: String,
    known: Album?,
    private val pictures: PatientReader,
) {
    private val details: DetailsLoader = DetailsLoader(scope, { page.state.value.data }, { page.amend(it) }) { photoIds ->
        api.completePhotos(albumId, photoIds, pictures)
    }
    val page: Loader<AlbumPage> = Loader(scope, known?.let { AlbumPage(it, null) }, ::read)

    /** Completes what is near the screen: in the grid, in the viewer or on the page of a [person], whichever is shown. */
    val nearby = NearbyDetails(scope, { page.state.value.data?.photo(it) ?: person?.photo(it) }) { photoIds ->
        coroutineScope {
            launch { complete(photoIds) }
            launch { person?.complete(photoIds) }
        }
    }

    /** The photo that the screen begins with. It is also loaded on its own, because that takes less time than the whole album. */
    var linkedId: String? = null

    /** Somebody whose photos in other albums are shown together with those of this one. Only the last person is kept. */
    private var person: OpenPerson? = null
    private val current get() = page.state.value.data

    init {
        pictures.add(nearby)
    }

    /** Completes these photos, or all of the album. See [DetailsLoader.load]. */
    suspend fun complete(photoIds: List<String>? = null): List<Photo> = details.load(photoIds)

    /**
     * Shows a change of a photo that the gallery service already keeps.
     *
     * @param isByUser whether it was made just now, so that details on their way may be from before it.
     */
    fun change(photoId: String, isByUser: Boolean = true, change: (Photo) -> Photo) {
        person?.change(photoId, isByUser, change)
        if (isByUser) details.changed(photoId)
        val changeOne = { photo: Photo -> if (photo.id == photoId) change(photo) else photo }
        val changePage = { page: AlbumPage -> page.copy(photos = page.photos?.map(changeOne), linked = page.linked?.let(changeOne)) }
        // The short list would not undo it, so there is no need to ask for the list again.
        if (hasList()) page.amend(changePage) else page.update(changePage)
    }

    fun person(id: String): OpenPerson = person?.takeIf { it.id == id }
        ?: OpenPerson(id, albumId, scope, api, ::hasList, pictures, nearby).also { person = it }

    /** Loads the person again whose page was opened last. */
    fun reloadPerson(): Job? = person?.page?.takeIf { it.state.value.data != null }?.reload()

    /** Somebody without photos is gone, so their page does not load again. */
    fun forgetPerson() {
        person = null
    }

    fun close() = pictures.remove(nearby)

    private fun hasList() = (current?.album?.details?.photoList ?: 0) > 0

    /** Null if it can't be loaded. The whole album then tells whether the photo is still there. */
    private suspend fun photo(id: String) = try {
        api.photo(albumId, id)
    } catch (_: GalleryException) {
        null
    }

    private suspend fun read(show: (AlbumPage) -> Unit): AlbumPage {
        val (album, listed) = supervisorScope {
            val linked = linkedId?.takeIf { current?.photos == null && current?.photo(it) == null }?.let { async { photo(it) } }
            // If this fails, the album itself tells better why it can't be opened.
            val early = if (hasList()) async { api.photoList(albumId) } else null
            val album = api.album(albumId)
            val listSize = album.details?.photoList
            if (listSize != null) show(AlbumPage(album, current?.photos, current?.linked))
            if (listSize == null || listSize == 0) early?.cancel()
            val showLinked = launch { linked?.await()?.let { if (listSize != null) show(AlbumPage(album, null, it)) } }
            val listed = when (listSize) {
                null -> null
                0 -> api.photos(albumId)
                else -> early?.await() ?: api.photoList(albumId)
            }
            showLinked.cancel()
            linked?.cancel()
            album to listed
        }
        // From here on nothing waits, so that no details can arrive before the page is shown.
        nearby.renew()
        return AlbumPage(album, listed?.let { details.renew(it, current?.known.orEmpty()) })
    }
}

/** Photos with their details, without those that are gone. The answer also brings the links to the thumbnails. */
internal suspend fun GallerySource.completePhotos(albumId: String, photoIds: List<String>, pictures: PatientReader): List<Photo> =
    detailedPhotos(albumId, photoIds).map { detailed ->
        detailed.photo.also { photo -> detailed.thumbnail?.let { pictures.keep(photo.image(albumId, PhotoVariant.Thumbnail), it) } }
    }
