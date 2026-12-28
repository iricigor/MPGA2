package online.iric.galleb.ui

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDownloads
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.Description
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoEdit
import online.iric.galleb.gallery.photoImageLoader
import online.iric.galleb.gallery.UploadCheck
import online.iric.galleb.gallery.UploadQueue
import online.iric.galleb.recognition.FaceScans
import online.iric.galleb.recognition.SwitchResult

/** Keeps the albums and images of one user, until that user signs out. */
class GalleryViewModel(
    val api: GallerySource,
    context: Context,
    val downloads: AlbumDownloads,
    val scans: FaceScans,
) : ViewModel() {
    val isDemo = api is DemoGallery
    val images = photoImageLoader(context, api.photoReader())
    val saver = PhotoSaver(viewModelScope, api.photoReader())
    val storage = StorageController(viewModelScope, api::storage)
    val favorites = FavoritesController(viewModelScope, api)
    val search = SearchController(viewModelScope, api)
    val overview = OverviewController(viewModelScope, api)
    val albums = Loader(viewModelScope) {
        try {
            val listing = api.albumListing()
            storage.permit(listing.canViewStorage)
            favorites.permit(listing.hasFavorites)
            search.permit(listing.hasSearch)
            overview.permit(listing.hasOverview)
            listing.items
        } catch (e: GalleryException) {
            if (!e.problem.isTemporary) storage.permit(false)
            throw e
        }
    }
    private val covers = CoverDates(viewModelScope, api::photo)

    /** The [albums] with the covers that tell their dates, as far as these are known. */
    val listing: StateFlow<Load<List<Album>>> = combine(albums.state, covers.found) { load, found ->
        load.copy(data = load.data?.map { it.withCover(found) })
    }.stateIn(viewModelScope, SharingStarted.Eagerly, albums.state.value)
    val views = ViewSettings(context)
    val greeting = Greeting()
    val mutations = Mutations(viewModelScope) {
        overview.onChanged()
        albums.reload().join()
    }
    private val albumRefreshers = mutableMapOf<String, suspend () -> Unit>()
    val uploads = UploadQueue(
        viewModelScope,
        send = { item, file, progress -> api.addPhoto(item.albumId, item.batch, item.index, file, progress) },
        changed = ::onPhotosChanged,
        lostAccess = { albums.reload() },
    )
    val uploadCheck = UploadCheck(viewModelScope, api, uploads::enqueue, restored = ::onPhotosChanged)

    init {
        viewModelScope.launch { albums.state.collect { load -> load.data?.let(covers::find) } }
    }

    /** Dates the album again after the dates of its photos changed. */
    fun onDatesChanged(albumId: String) {
        covers.forget(albumId)
        albums.state.value.data?.let(covers::find)
    }

    /** Takes the mark for new activity away in every list of albums. */
    fun onActivitySeen(seen: Album) = albums.update { all ->
        all.map { if (it.id == seen.id) it.copy(details = it.details?.copy(newActivity = seen.details?.newActivity == true)) else it }
    }

    /** Loads the album again if it is on the screen, and the list of albums. */
    suspend fun onPhotosChanged(albumId: String) {
        overview.onChanged()
        albumRefreshers[albumId]?.invoke()
        albums.reload().join()
    }

    fun observeAlbum(id: String, refresh: (suspend () -> Unit)?) {
        if (refresh == null) albumRefreshers.remove(id) else albumRefreshers[id] = refresh
    }

    override fun onCleared() {
        storage.permit(false)
        images.shutdown()
    }
}

/** @property photos null until they are loaded, and always for a user who is not a member of the album. */
data class AlbumPage(val album: Album, val photos: List<Photo>?)

/** The photos of a tagged person as they were when the viewer opened. They stay while the user changes tags. */
class PersonPhotos(val name: String, val ids: Set<String>)

/**
 * @param known what the list of albums already told about this album.
 * @param onChanged called after every change of the album, its photos or its people.
 */
class AlbumViewModel(
    private val api: GallerySource,
    private val albumId: String,
    known: Album?,
    onChanged: () -> Unit = {},
) : ViewModel() {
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
    private val responses = mutableMapOf<String, ResponsesController>()
    val members = Loader(viewModelScope) { api.members(albumId) }
    val bin = Loader(viewModelScope) { api.recycleBin(albumId) }

    /** What happened in the album, as far back as the user went. */
    val activity = Loader(viewModelScope) {
        var known = api.activity(albumId)
        repeat(olderActivityPages) {
            val older = api.activity(albumId, known.cursor ?: return@Loader known)
            known = older.copy(entries = (known.entries + older.entries).distinctBy { it.id }, latest = known.latest)
        }
        known
    }
    private var olderActivityPages = 0

    /** Everybody who is tagged in the photos. */
    val people = Loader(viewModelScope) { api.faces.people(albumId) }

    /** Set while the viewer shows the photos of one person. */
    var personPhotos by mutableStateOf<PersonPhotos?>(null)
    private var openPerson: Pair<String, Loader<Person>>? = null
    val faceTags = FaceTagsController(
        viewModelScope, api.faces, albumId,
        onEdited = { page.reload() },
        onTags = { photoId, version, tags -> recognition.known.tagged(photoId, version, tags) },
    ) { changed ->
        page.update { it.copy(album = changed) }
        reloadPeople()
    }
    val recognition: RecognitionController = RecognitionController(viewModelScope, api.recognition, albumId, onTurnedOff = { page.reload() }) { changed ->
        page.update { it.copy(album = changed) }
        reloadPeople()
        if (faceTags.photoId != null) faceTags.load()
    }
    val mutations = Mutations(viewModelScope) {
        onChanged()
        reload()
        if (members.state.value.data != null) members.reload().join()
        if (bin.state.value.data != null) bin.reload().join()
    }

    /** Gives one person access to several albums, of which this is usually one. */
    val invitations = InvitationsController(viewModelScope, { id, input -> api.addMember(id, input) }) {
        onChanged()
        reload()
        members.reload().join()
    }

    /** The photo whose edit was just saved, until its editor is gone. */
    var editedPhotoId by mutableStateOf<String?>(null)

    /** Loads the recycle bin again if it was opened. */
    suspend fun refreshBin() {
        if (bin.state.value.data != null) bin.reload().join()
    }

    /** What the user does with several photos together. */
    val bulk = BulkController(viewModelScope)

    /** Loads the album again, and its activity and people if the user has looked at those. */
    suspend fun reload() {
        page.reload().join()
        if (activity.state.value.data != null) activity.reload().join()
        recognition.known.refresh()
        reloadPeople().joinAll()
    }

    /** Turns recognition on or off. Turning it off deletes what it stored. */
    suspend fun switchRecognition(isOn: Boolean): SwitchResult = api.recognition.switch(albumId, isOn).also { result ->
        recognition.forget()
        page.update { it.copy(album = result.album) }
    }

    private fun reloadPeople(): List<Job> =
        listOfNotNull(people, openPerson?.second).filter { it.state.value.data != null }.map { it.reload() }

    /** Only the last person is kept. */
    fun person(personId: String): Loader<Person> = openPerson?.takeIf { it.first == personId }?.second
        ?: Loader(viewModelScope) { api.faces.person(albumId, personId) }.also { openPerson = personId to it }

    suspend fun renamePerson(personId: String, name: String) = api.faces.rename(albumId, personId, name)

    suspend fun mergePerson(personId: String, into: String) {
        api.faces.merge(albumId, personId, into)
        openPerson = null
    }

    suspend fun removePerson(personId: String) {
        api.faces.remove(albumId, personId)
        openPerson = null
    }

    fun showOlderActivity(): Job {
        olderActivityPages++
        return activity.reload()
    }

    /** @return the album without its mark, or null when that failed. The next visit then tries again. */
    suspend fun markActivitySeen(latest: String): Album? = try {
        api.markActivitySeen(albumId, latest).also { seen -> page.update { it.copy(album = seen) } }
    } catch (_: GalleryException) {
        null
    }

    /** @param date yyyy, yyyy-mm or yyyy-mm-dd, or empty to go back to the best available date. */
    suspend fun setPhotoDate(photoIds: List<String>, date: String) = api.setPhotoDate(albumId, photoIds, date)

    suspend fun describe(photoId: String, description: Description) = api.describePhoto(albumId, photoId, description)

    /** Changes how members see a photo, or goes back to the original when [edit] is null. */
    suspend fun edit(photoId: String, edit: PhotoEdit?, version: Int) = api.editPhoto(albumId, photoId, edit, version)

    /** Shows a favorite that the gallery service already keeps. */
    fun showFavorite(photoId: String, isFavorite: Boolean) = changePhoto(photoId) { it.copy(isFavorite = isFavorite) }

    fun details(photoId: String): Loader<PhotoDetails> =
        details.getOrPut(photoId) { Loader(viewModelScope) { api.photoDetails(albumId, photoId) } }

    fun responses(photoId: String): ResponsesController = responses.getOrPut(photoId) {
        ResponsesController(
            ReactionsController(viewModelScope, api.responses, albumId, photoId) { count ->
                changePhoto(photoId) { it.copy(reactionCount = count) }
            },
            CommentsController(viewModelScope, api.responses, albumId, photoId) { change ->
                changePhoto(photoId) { it.copy(commentCount = change(it.commentCount)) }
            },
        )
    }

    private fun changePhoto(photoId: String, change: (Photo) -> Photo) = page.update { page ->
        page.copy(photos = page.photos?.map { if (it.id == photoId) change(it) else it })
    }
}
