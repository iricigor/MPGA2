package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.Photo

/** @property others the other albums with this person that could be loaded, by ID. */
data class PersonPage(val person: Person, val others: Map<String, AlbumPage>) {
    /** What is known about a photo of another album. */
    fun photo(id: String): Photo? = others.values.firstNotNullOfOrNull { it.photo(id) }
}

/**
 * The photos of a tagged person as they were when the viewer opened. They stay while the user changes tags.
 *
 * @property elsewhere set when some of them are in other albums.
 */
class PersonPhotos(val name: String, val ids: Set<String>, val elsewhere: PhotosElsewhere? = null)

/** @property places the album of each photo, by its ID. */
class PhotosElsewhere(val photos: List<Favorite>, val places: Map<String, Album>, val person: OpenPerson) {
    /**
     * Those that are still in their albums. An album that could not be loaded again tells nothing about its photos.
     *
     * @param home the album that is open.
     */
    fun left(home: AlbumPage?, others: Map<String, AlbumPage>): List<Photo> = photos.filter { (photo, albumId) ->
        val album = if (home?.album?.id == albumId) home else others[albumId]
        album?.photos == null || album.photo(photo.id) != null
    }.map { it.photo }
}

/**
 * Somebody with photos in the open album and maybe in others. Only the other albums are loaded here. The details of their
 * photos follow when somebody looks at them, like those of the open album. Use it on the main thread only.
 *
 * @param homeId the album that is open.
 * @param hasLists whether the gallery service has short lists of photos.
 * @param pictures shows the thumbnails.
 * @param nearby asks for the details of what is near the screen.
 */
class OpenPerson(
    val id: String,
    private val homeId: String,
    private val scope: CoroutineScope,
    private val api: GallerySource,
    private val hasLists: () -> Boolean,
    private val pictures: PatientReader,
    private val nearby: NearbyDetails,
) {
    private val details = mutableMapOf<String, DetailsLoader>()
    val page: Loader<PersonPage> = Loader(scope) { load() }
    private val others get() = page.state.value.data?.others.orEmpty()

    fun photo(photoId: String): Photo? = page.state.value.data?.photo(photoId)

    /** Completes those of these photos that are in the other albums. */
    suspend fun complete(photoIds: List<String>) = coroutineScope {
        others.forEach { (albumId, album) ->
            val here = photoIds.filter { album.photo(it) != null }
            if (here.isNotEmpty()) launch { detailsOf(albumId).load(here) }
        }
    }

    /** Shows a change of a photo in another album. See [AlbumPhotos.change]. */
    fun change(photoId: String, isByUser: Boolean, change: (Photo) -> Photo) {
        val albumId = others.entries.find { it.value.photo(photoId) != null }?.key ?: return
        if (isByUser) detailsOf(albumId).changed(photoId)
        amend(albumId) { album -> album.copy(photos = album.photos?.map { if (it.id == photoId) change(it) else it }) }
    }

    private fun detailsOf(albumId: String) = details.getOrPut(albumId) {
        DetailsLoader(scope, { others[albumId] }, { amend(albumId, it) }) { api.completePhotos(albumId, it, pictures) }
    }

    private fun amend(albumId: String, change: (AlbumPage) -> AlbumPage) = page.amend { shown ->
        shown.others[albumId]?.let { shown.copy(others = shown.others + (albumId to change(it))) } ?: shown
    }

    private suspend fun load(): PersonPage {
        val (person, albums) = coroutineScope {
            val person = api.faces.person(homeId, id)
            val albumIds = person.connected?.people.orEmpty().map { it.albumId }.filter { it != homeId }
            person to albumIds.map { async { album(it) } }.awaitAll().filterNotNull()
        }
        // From here on nothing waits, so that no details can arrive before the page is shown.
        nearby.renew()
        val before = others
        return PersonPage(person, albums.associate { (album, photos) ->
            album.id to AlbumPage(album, detailsOf(album.id).renew(photos.orEmpty(), before[album.id]?.known.orEmpty()))
        })
    }

    /** Null if it can't be loaded. The page still shows the photos of the other albums. */
    private suspend fun album(albumId: String): AlbumPage? = try {
        coroutineScope {
            val album = async { api.album(albumId) }
            val photos = if (hasLists()) api.photoList(albumId) else api.photos(albumId)
            AlbumPage(album.await(), photos)
        }
    } catch (_: GalleryException) {
        null
    }
}
