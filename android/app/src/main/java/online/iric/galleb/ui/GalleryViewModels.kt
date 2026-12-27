package online.iric.galleb.ui

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import online.iric.galleb.Services
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryApi
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoLinks
import online.iric.galleb.gallery.photoImageLoader

/** Keeps the albums and images of one user, until that user signs out. */
class GalleryViewModel(services: Services, context: Context) : ViewModel() {
    val api = services.api
    val images = photoImageLoader(context, PhotoLinks(api::photoLink), services.http)
    val albums = Loader(viewModelScope) { api.albums() }

    override fun onCleared() = images.shutdown()
}

/** @property photos null until they are loaded, and always for a user who is not a member of the album. */
data class AlbumPage(val album: Album, val photos: List<Photo>?)

/** @param known what the list of albums already told about this album. */
class AlbumViewModel(private val api: GalleryApi, private val albumId: String, known: Album?) : ViewModel() {
    val page: Loader<AlbumPage> = Loader(viewModelScope, known?.let { AlbumPage(it, null) }) { show ->
        val album = api.album(albumId)
        if (album.details == null) {
            AlbumPage(album, null)
        } else {
            show(AlbumPage(album, page.state.value.data?.photos))
            AlbumPage(album, api.photos(albumId))
        }
    }

    private val details = mutableMapOf<String, Loader<PhotoDetails>>()

    fun details(photoId: String): Loader<PhotoDetails> =
        details.getOrPut(photoId) { Loader(viewModelScope) { api.photoDetails(albumId, photoId) } }
}
