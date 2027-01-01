package online.iric.galleb.ui

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDownloads
import online.iric.galleb.gallery.ConnectedPerson
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.Description
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.NewName
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.PhotoEdit
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.gallery.photoImageLoader
import online.iric.galleb.gallery.tidyName
import online.iric.galleb.gallery.UploadLimit
import online.iric.galleb.gallery.UploadMemory
import online.iric.galleb.gallery.UploadQueue
import online.iric.galleb.gallery.withVisibleAccess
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
    val pictures = PatientReader(api.photoReader())
    val images = photoImageLoader(context, pictures)
    val saver = PhotoSaver(viewModelScope, api.photoReader())
    val storage = StorageController(viewModelScope, api::storage)
    val access = AccessController(viewModelScope, api::members)
    val favorites = FavoritesController(viewModelScope, api)
    val search = SearchController(viewModelScope, api)
    val guesses = GuessesController(viewModelScope, api.guesses)
    val overview = OverviewController(viewModelScope, api)

    /** What is known about people for all albums, so that every album can be compared with the others. */
    val otherAlbums = OtherAlbums(viewModelScope, api.faces, api.recognition, usable = {
        albums.state.value.data.orEmpty().filter { it.details?.canRecognize == true }.mapTo(mutableSetOf(), Album::id)
    })
    val albums: Loader<List<Album>> = Loader(viewModelScope) {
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
    val greeting = VisitGreeting()
    val mutations = Mutations(viewModelScope) {
        overview.onChanged()
        albums.reload().join()
    }
    private val albumRefreshers = mutableMapOf<String, suspend () -> Unit>()

    // The demo keeps the added photos in memory, and adds one at a time.
    private val uploadMemory = if (isDemo) UploadMemory(Runtime.getRuntime().maxMemory() / 4) else UploadMemory()
    val uploads = UploadQueue(
        viewModelScope,
        api,
        changed = { albumId -> viewModelScope.launch { onPhotosChanged(albumId) } },
        lostAccess = { albums.reload() },
        memory = uploadMemory,
        limit = UploadLimit(if (isDemo) 1 else uploadMemory.mostUploads),
    )

    /** The album whose duplicates the user asked to review. */
    var reviewing by mutableStateOf<String?>(null)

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

    /** The list of albums tells whether there is anything to guess, and the guesses from before may miss an album or have one too many. */
    fun onPhotoSearchSwitched() {
        guesses.expectChanges()
        albums.reload()
    }

    /** Loads the album again if it is on the screen, and the list of albums. */
    suspend fun onPhotosChanged(albumId: String) {
        overview.onChanged()
        albumRefreshers[albumId]?.invoke()
        albums.reload().join()
    }

    /** Loads the people of all albums again, for the albums that the user can open now. */
    fun refreshAccess(): Job = viewModelScope.launch {
        albums.refresh().join()
        albums.state.value.data?.let { access.load(it.withVisibleAccess()).join() }
    }

    fun observeAlbum(id: String, refresh: (suspend () -> Unit)?) {
        if (refresh == null) albumRefreshers.remove(id) else albumRefreshers[id] = refresh
    }

    override fun onCleared() {
        storage.permit(false)
        images.shutdown()
    }
}

/**
 * The photos of a tagged person as they were when the viewer opened. They stay while the user changes tags.
 *
 * @property elsewhere set when some of them are in other albums.
 */
class PersonPhotos(val name: String, val ids: Set<String>, val elsewhere: PhotosElsewhere? = null)

/** @property places the album of each photo, by its ID. */
class PhotosElsewhere(val photos: List<Favorite>, val places: Map<String, Album>)

/** @property names of people in the same albums. */
class NameHelp(val names: List<String>, val offers: List<Offer>)

/** @property others the other albums with this person that could be loaded, by ID. */
class PersonPage(val person: Person, val others: Map<String, AlbumPage>)

/**
 * @param known what the list of albums already told about this album.
 * @param pictures shows the thumbnails of the album.
 * @param otherAlbums the people of all albums, to compare those of this one with.
 * @param onChanged called after every change of the album, its photos or its people.
 */
class AlbumViewModel(
    private val api: GallerySource,
    private val albumId: String,
    known: Album?,
    pictures: PatientReader,
    private val otherAlbums: OtherAlbums,
    onChanged: () -> Unit = {},
) : ViewModel() {
    val photos = AlbumPhotos(viewModelScope, api, albumId, known, pictures)
    val page: Loader<AlbumPage> = photos.page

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

    /** People of other albums who may be somebody that gets tagged here. */
    val offers = Loader(viewModelScope) { api.faces.offers(albumId) }

    /** Whether the user can connect people of this album with others, and name them in all its photos. */
    private val canConnect get() = page.state.value.data?.album?.details?.let { it.faces?.connect == true && it.role.canEdit } == true

    /** Set while the viewer shows the photos of one person. */
    var personPhotos by mutableStateOf<PersonPhotos?>(null)

    /** What the viewer showed last, in case the open photo leaves the album. */
    var lastView: LastView? = null

    /** Whether the user is changing the open photo or writing about it. It then stays on the screen even without the album. */
    var isWriting by mutableStateOf(false)
    private var openPerson: Pair<String, Loader<PersonPage>>? = null
    val faceTags = FaceTagsController(
        viewModelScope, api.faces, albumId,
        onEdited = { page.reload() },
        onTags = { photoId, version, tags -> recognition.known.tagged(photoId, version, tags) },
        connects = { canConnect },
    ) { changed ->
        page.update { it.copy(album = changed) }
        reloadPeople()
        across.refresh()
    }
    val recognition: RecognitionController = RecognitionController(
        viewModelScope, api.recognition, albumId,
        onTurnedOff = { page.reload() },
        onChange = { changed ->
            page.update { it.copy(album = changed) }
            reloadPeople()
            across.refresh()
            if (faceTags.photoId != null) faceTags.load()
        },
        connect = { personId, other -> api.faces.join(albumId, personId, other) },
    )

    /** Asks whether people of other albums are the same as those of this one. */
    val across: AcrossController = AcrossController(
        viewModelScope, api.faces, albumId, otherAlbums, recognition.known,
        canCompare = { page.state.value.data?.album?.details?.canRecognize == true },
        onConnected = { reloadPeople() },
    )
    val mutations = Mutations(viewModelScope) {
        onChanged()
        reload()
        if (members.state.value.data != null) members.reload().join()
        if (bin.state.value.data != null) bin.reload().join()
    }

    /** Gives one person access to several albums, of which this is usually one. */
    val invitations = InvitationsController(viewModelScope, api::members, { id, input -> api.addMember(id, input) }) {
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

    /** The photos that a question is about, with the details that tell what is possible. They stay when the screen turns. */
    var asked by mutableStateOf<Loader<List<Photo>>?>(null)
        private set

    /** @param photoIds null when there is no question any more. */
    fun ask(photoIds: List<String>?) {
        asked = if (photoIds == null) null
        else asked ?: Loader<List<Photo>>(viewModelScope) { photos.complete(photoIds) }.also { it.refresh() }
    }

    /** All photos of the album with their details. */
    val everything = Loader<List<Photo>>(viewModelScope) { photos.complete() }

    /** Loads the album again, and its activity and people if the user has looked at those. */
    suspend fun reload() {
        page.reload().join()
        if (activity.state.value.data != null) activity.reload().join()
        recognition.known.refresh()
        reloadPeople().joinAll()
    }

    /** How far the gallery service is with the photos, while photo search is on. */
    val searchProgress = Loader(viewModelScope) { api.guesses.progress(albumId) }

    /** Turns photo search on or off. Turning it off deletes what the gallery service stored for it. */
    suspend fun switchPhotoSearch(isOn: Boolean): SwitchResult = api.guesses.switch(albumId, isOn).also { result ->
        page.update { it.copy(album = result.album) }
    }

    /** Turns recognition on or off. Turning it off deletes what it stored. */
    suspend fun switchRecognition(isOn: Boolean): SwitchResult = changingPeople { api.recognition.switch(albumId, isOn) }.also { result ->
        recognition.forget()
        page.update { it.copy(album = result.album) }
    }

    /** What is known about all albums is not right any more, even if only a part of the change was possible. */
    private suspend fun <T> changingPeople(change: suspend () -> T): T = try {
        change()
    } finally {
        otherAlbums.forget()
    }

    private fun reloadPeople(): List<Job> =
        listOfNotNull(people, offers, openPerson?.second).filter { it.state.value.data != null }.map { it.reload() }

    /** Only the last person is kept. */
    fun person(personId: String): Loader<PersonPage> = openPerson?.takeIf { it.first == personId }?.second
        ?: Loader(viewModelScope) { loadPerson(personId) }.also { openPerson = personId to it }

    private suspend fun loadPerson(personId: String): PersonPage = coroutineScope {
        val person = api.faces.person(albumId, personId)
        val others = person.connected?.people.orEmpty().map { it.albumId }.filter { it != albumId }.map { id ->
            async {
                try {
                    val album = async { api.album(id) }
                    val photos = api.photos(id)
                    id to AlbumPage(album.await(), photos)
                } catch (_: GalleryException) {
                    // The page still shows the photos of the other albums.
                    null
                }
            }
        }
        PersonPage(person, others.awaitAll().filterNotNull().toMap())
    }

    suspend fun renamePerson(personId: String, name: String) = changingPeople { api.faces.rename(albumId, personId, name) }

    suspend fun mergePerson(personId: String, into: String) {
        changingPeople { api.faces.merge(albumId, personId, into) }
        openPerson = null
    }

    /** People of other albums who may be the same as this one. */
    fun offersFor(personId: String): Loader<List<Offer>> = Loader(viewModelScope) { api.faces.offers(albumId, personId) }

    suspend fun joinPerson(personId: String, other: PersonPlace) = changingPeople { api.faces.join(albumId, personId, other) }

    suspend fun separatePerson(place: PersonPlace) = changingPeople { api.faces.separate(place.albumId, place.personId) }

    /** Names that may replace the person of [parts]. What cannot be loaded is left out, because it only helps to type. */
    suspend fun namesInsteadOf(parts: List<ConnectedPerson>): NameHelp = coroutineScope {
        val names = parts.map { part -> async { orNone { api.faces.people(part.albumId) }.filter { it.id != part.id }.map { it.name } } }
        val offers = parts.map { part -> async { orNone { api.faces.offers(part.albumId) } } }
        NameHelp(
            names.awaitAll().flatten().distinctBy { tidyName(it).lowercase() },
            offers.awaitAll().flatten().distinctBy { it.place },
        )
    }

    private suspend fun <T> orNone(load: suspend () -> List<T>): List<T> = try {
        load()
    } catch (_: GalleryException) {
        emptyList()
    }

    /** @param to null when it is nobody in particular. */
    suspend fun correctPerson(parts: List<ConnectedPerson>, photoIds: Set<String>, to: NewName?): CorrectionResult =
        changingPeople { correctPhotos(api.faces, parts, photoIds, to) }

    /** Somebody without photos is gone, so their page does not load again. */
    fun forgetPerson() {
        openPerson = null
    }

    suspend fun removePerson(personId: String) {
        changingPeople { api.faces.remove(albumId, personId) }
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

    suspend fun describe(photoId: String, description: Description): Photo =
        api.describePhoto(albumId, photoId, description).also(::show)

    /** Changes how members see a photo, or goes back to the original when [edit] is null. */
    suspend fun edit(photoId: String, edit: PhotoEdit?, version: Int): Photo =
        api.editPhoto(albumId, photoId, edit, version).also(::show)

    private fun show(changed: Photo) = photos.change(changed.id) { changed }

    /** Shows a favorite that the gallery service already keeps. */
    fun showFavorite(photoId: String, isFavorite: Boolean) = photos.change(photoId) { it.copy(isFavorite = isFavorite) }

    fun details(photoId: String): Loader<PhotoDetails> =
        details.getOrPut(photoId) { Loader(viewModelScope) { api.photoDetails(albumId, photoId) } }

    fun responses(photoId: String): ResponsesController = responses.getOrPut(photoId) {
        ResponsesController(
            ReactionsController(viewModelScope, api.responses, albumId, photoId) { count ->
                photos.change(photoId) { it.copy(reactionCount = count) }
            },
            CommentsController(viewModelScope, api.responses, albumId, photoId) { change ->
                photos.change(photoId) { it.copy(commentCount = change(it.commentCount)) }
            },
        )
    }

    override fun onCleared() = photos.close()
}
