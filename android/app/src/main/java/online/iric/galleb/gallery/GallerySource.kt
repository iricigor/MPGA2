package online.iric.galleb.gallery

import okio.BufferedSource
import online.iric.galleb.recognition.FaceRecognition

/** Where the screens get their albums and photos from. Every failure is a [GalleryException]. */
interface GallerySource {
    /** What the latest [albumListing] told. */
    val canCreateAlbums: Boolean

    val responses: PhotoResponses
    val faces: PhotoFaces
    val overview: PhotoOverview
    val recognition: FaceRecognition
    val guesses: PhotoGuesses

    suspend fun albumListing(): AlbumListing

    suspend fun storage(): StorageUsage

    suspend fun createAlbum(input: AlbumInput): Album

    suspend fun updateAlbum(album: Album, input: AlbumInput): Album

    suspend fun setCover(albumId: String, photoId: String): Album

    suspend fun deleteAlbum(album: Album): Deletion

    suspend fun album(id: String): Album

    suspend fun resolveAlbumAlias(alias: String): String

    suspend fun members(albumId: String): List<Member>

    suspend fun addMember(albumId: String, input: MemberInput): Member

    suspend fun setRole(albumId: String, member: Member, role: Role): Member

    suspend fun removeMember(albumId: String, member: Member)

    /**
     * Tells what happened in the album lately.
     *
     * @param cursor continues after an earlier page.
     */
    suspend fun activity(albumId: String, cursor: String? = null): ActivityPage

    /**
     * Remembers that the user has seen the activity.
     *
     * @param latest from the page that the user saw. Whatever happened later still counts as new.
     */
    suspend fun markActivitySeen(albumId: String, latest: String): Album

    suspend fun photos(albumId: String): List<Photo>

    /** The short list of all photos, which is much faster. Only for albums with [AlbumDetails.photoList]. */
    suspend fun photoList(albumId: String): List<Photo> = photos(albumId)

    /**
     * These photos with their details, without those that are no longer in the album.
     *
     * @param photoIds at most as many as [AlbumDetails.photoList].
     */
    suspend fun detailedPhotos(albumId: String, photoIds: List<String>): List<DetailedPhoto> =
        photos(albumId).filter { it.id in photoIds }.map { DetailedPhoto(it) }

    suspend fun photo(albumId: String, photoId: String): Photo

    suspend fun photoDetails(albumId: String, photoId: String): PhotoDetails

    /** @param date as yyyy, yyyy-mm or yyyy-mm-dd, or empty to go back to the automatic date. */
    suspend fun setPhotoDate(albumId: String, photoIds: List<String>, date: String)

    /**
     * Saves the caption and the tags of a photo. Fails with [Problem.DescriptionChanged] when someone else did so after
     * the version of the [description].
     */
    suspend fun describePhoto(albumId: String, photoId: String, description: Description): Photo

    /**
     * Saves the steps from the original to the picture that all members see, or reverts the photo when [edit] is null.
     * Fails with [Problem.PhotoEdited] when someone else did so after the given [version].
     */
    suspend fun editPhoto(albumId: String, photoId: String, edit: PhotoEdit?, version: Int): Photo

    suspend fun setFavorite(albumId: String, photoId: String, isFavorite: Boolean)

    /** The photos that the user marked in all albums that they can still open. */
    suspend fun favorites(): List<Favorite>

    /**
     * Looks through some of the photos in the albums of the user.
     *
     * @param query has to be the same for every step of a search.
     * @param cursor continues after an earlier step.
     */
    suspend fun searchPhotos(query: SearchQuery, cursor: String? = null): SearchStep

    /**
     * Tells what the user can choose in the filters, also step by step.
     *
     * @param albumId is empty for all albums.
     */
    suspend fun searchChoices(albumId: String, cursor: String? = null): ChoicesStep

    /**
     * Adds a photo.
     *
     * @param batch identifies the photo together with [index], so that trying again does not add it twice.
     * @param sent receives the number of bytes sent so far, on any thread. It starts again when they have to be sent again.
     * @return the id of the new photo.
     */
    suspend fun addPhoto(albumId: String, batch: String, index: Int, file: UploadFile, sent: (Long) -> Unit): String

    /** Moves the photo to the recycle bin of the album. */
    suspend fun deletePhoto(albumId: String, photoId: String): Deletion

    /**
     * Moves photos to another album, where they get new IDs. Asking for the same again is safe, also when some of the
     * photos have moved already.
     *
     * @param photoIds at most as many as [AlbumDetails.movePhotos].
     */
    suspend fun movePhotos(albumId: String, photoIds: List<String>, targetId: String): Map<String, PhotoOutcome>

    /** The deleted photos that the user may restore, the latest first. */
    suspend fun recycleBin(albumId: String): List<BinnedPhoto>

    suspend fun restorePhoto(albumId: String, photoId: String)

    /** Deletes a photo of the recycle bin for good. */
    suspend fun deletePermanently(albumId: String, photoId: String): Deletion

    /** @param until the latest [BinnedPhoto.deletedAt] that the user saw. Photos deleted later stay. */
    suspend fun emptyBin(albumId: String, until: String): Deletion

    /** Finds the photos of the album and its recycle bin that are identical to files with these SHA-256 digests. */
    suspend fun findPhotos(albumId: String, digests: Collection<String>): List<KnownPhoto>

    /** Starts reading images. The reader may keep links to private photos, so it belongs to one user. */
    fun photoReader(): PhotoReader
}

/** @property thumbnail the link to the thumbnail, when the gallery service added it. */
class DetailedPhoto(val photo: Photo, val thumbnail: PhotoLink? = null)

fun interface PhotoReader {
    suspend fun read(image: PhotoImage): BufferedSource

    /** Takes over a link that arrived with something else, so that nobody has to ask for it. */
    fun keep(image: PhotoImage, link: PhotoLink) = Unit

    /** Whether a link to the image is known that still works. */
    fun knows(image: PhotoImage): Boolean = false
}
