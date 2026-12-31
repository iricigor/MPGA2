package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeParseException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okio.buffer
import okio.source
import online.iric.galleb.recognition.FaceModels
import online.iric.galleb.recognition.RecognitionRules

internal val EMAIL = Regex("""[^\s@]+@[^\s@]+\.[^\s@]+""")
private val DATE = Regex("""[0-9]{4}(-[0-9]{2}){0,2}""")

/** The gallery service keeps deleted photos for as many days. */
private const val BIN_DAYS = 30

/** The gallery service keeps the activity for as many days. */
private const val ACTIVITY_DAYS = 90

/** The gallery service moves as many photos at once. */
private const val MOVE_PHOTOS = 20

class StoredFile(val details: PhotoDetails, val bytes: ByteArray)

/**
 * @property properties what the file tells about itself, known before it is drawn.
 * @property draw makes the file when somebody first looks at the photo.
 */
class SamplePhoto(
    val photo: Photo, val properties: List<Pair<String, String>> = emptyList(), val draw: () -> StoredFile,
)

/**
 * The gallery of the account-free demo, with the rules of the website's demo. It lives in memory only, and has
 * no access to the network or to a session, so it can never upload anything or use the gallery API.
 *
 * Changes come from the main thread, while images are read from any thread.
 *
 * @param capacity how many bytes of photos fit.
 * @param render creates the picture that an edit makes from a photo of a given size.
 * @param inspect rejects a file that cannot be shown.
 */
class DemoGallery(
    private val name: String,
    private val email: String,
    private val capacity: Long = Runtime.getRuntime().maxMemory() / 3,
    private val render: suspend (StoredFile, PhotoSize, PhotoEdit) -> EditedPicture = ::renderEdit,
    private val inspect: suspend (UploadFile) -> PhotoDetails = ::inspectPhoto,
) : GallerySource {
    /** The user of the demo, as the one who added a photo. */
    val self = Uploader(newId(), name, isSelf = true)

    override val responses = DemoResponses(self, requirePhoto = ::stored)

    override val faces = DemoFaces(
        album = { find(it).toAlbum() },
        photoIds = { id -> find(id).photos.map { it.photo.id }.toSet() },
        photo = { albumId, photoId -> stored(albumId, photoId).photo },
        newId = ::newId,
    )

    override val recognition = DemoRecognition(
        album = { find(it).toAlbum() },
        photos = { id -> find(id).photos.map { it.photo } },
        setOn = { id, on -> change(id) { it.copy(isRecognitionOn = on) }.toAlbum() },
        names = faces,
        newId = ::newId,
    )

    /** The demo cannot tell what is in a photo, so its albums do not offer photo search. */
    override val guesses = object : PhotoGuesses {
        override suspend fun find(text: String, albumId: String, cursor: String?) = refuse()
        override suspend fun switch(albumId: String, isOn: Boolean) = refuse()
        override suspend fun progress(albumId: String) = refuse()

        private fun refuse(): Nothing = throw GalleryException(Problem.Failed(404, null))
    }

    override val overview = DemoOverview {
        albums.map { album -> album.toAlbum() to album.photos.map { responses.counted(it.photo) } }
    }

    /**
     * @property number tells the position in the album, also after the photo was deleted and restored.
     * @property edited the picture that members see when the photo is edited.
     */
    private class StoredPhoto(
        private val described: Photo, val number: Int, val properties: List<Pair<String, String>>, private val file: Lazy<StoredFile>,
        val edited: EditedPicture? = null,
    ) {
        val original get() = file.value
        val details get() = file.value.details
        val bytes get() = file.value.bytes
        val digest by lazy { described.digest.ifEmpty { sha256(bytes) } }

        /** Leaves out a sample that nobody has looked at yet, which is not drawn just to measure it. */
        val usedBytes get() = if (file.isInitialized()) bytes.size.toLong() else 0

        /** A sample that nobody has looked at yet is not drawn for its digest. It has no copies, so any other text will do. */
        val photo get() = described.copy(digest = if (file.isInitialized()) digest else "sample-$number", size = usedBytes)

        fun changed(number: Int = this.number, change: (Photo) -> Photo) =
            StoredPhoto(change(described), number, properties, file, edited)

        fun edited(edit: PhotoEdit?, picture: EditedPicture?) = StoredPhoto(
            described.copy(
                edit = edit,
                editVersion = (described.editVersion ?: 0) + 1,
                shownWidth = picture?.width ?: 0,
                shownHeight = picture?.height ?: 0,
            ),
            number, properties, file, picture,
        )
    }

    private class DeletedPhoto(val stored: StoredPhoto, val deletedBy: String) {
        val deletedAt: Instant = Instant.now()

        fun toBinned() = BinnedPhoto(
            stored.photo, deletedAt.toString(), deletedBy, (deletedAt + Duration.ofDays(BIN_DAYS.toLong())).toString(),
        )
    }

    private data class StoredAlbum(
        val id: String,
        val input: AlbumInput,
        val members: List<Member>,
        val photos: List<StoredPhoto> = emptyList(),
        /** The latest first. */
        val bin: List<DeletedPhoto> = emptyList(),
        val coverPhotoId: String? = null,
        val coverVersion: Int = 0,
        val isRecognitionOn: Boolean = false,
        val createdAt: String = Instant.now().toString(),
    )

    @Volatile
    private var albums = emptyList<StoredAlbum>()
    private var addedPhotos = 0

    /** Where photos went that moved to another album, by the ID they had before. */
    private val moved = mutableMapOf<String, PhotoPlace>()
    private val log = ActivityLog(self)

    override val canCreateAlbums = true

    override suspend fun albumListing() = AlbumListing(
        albums.map { it.toAlbum() }, canCreate = true, canViewStorage = false, hasFavorites = true, hasSearch = true,
        hasOverview = true,
    )

    override suspend fun storage(): StorageUsage = throw GalleryException(Problem.Failed(403, null))

    override suspend fun createAlbum(input: AlbumInput): Album {
        val album = StoredAlbum(newId(), input.checked(), listOf(admin()))
        albums += album
        return album.toAlbum()
    }

    /**
     * Adds an album that the demo opens with, shared by fictional [others].
     *
     * @param activity what happened in the album before, the oldest first.
     * @param isSeen whether the user of the demo knows that already.
     */
    fun addSample(
        input: AlbumInput, others: List<Member>, photos: List<SamplePhoto>, activity: List<ActivityEntry>, isSeen: Boolean = false,
    ) {
        val stored = photos.map { StoredPhoto(it.photo, ++addedPhotos, it.properties, lazy(it.draw)) }
        val album = StoredAlbum(newId(), input, listOf(admin()) + others, stored)
        log.replace(album.id, activity)
        if (isSeen) log.see(album.id, activity.last().at)
        albums += album
    }

    /** Adds what fictional people think about a photo of a sample. */
    fun addSampleResponses(photoName: String, reactions: List<Reaction>, comments: List<SampleComment> = emptyList()) {
        val photo = albums.flatMap { it.photos }.first { it.photo.name == photoName }.photo
        responses.addSamples(photo.id, reactions, comments)
    }

    /** Tags fictional people in a photo of a sample. */
    fun addSampleFaces(photoName: String, people: List<Pair<String, FaceArea?>>) {
        val album = albums.first { album -> album.photos.any { it.photo.name == photoName } }
        val photo = album.photos.first { it.photo.name == photoName }.photo
        for ((name, area) in people) faces.addSample(album.id, photo.id, name, area)
    }

    override suspend fun updateAlbum(album: Album, input: AlbumInput): Album {
        val checked = input.checked()
        val previous = find(album.id).input
        val changed = change(album.id) { it.copy(input = checked) }
        if (checked.title != previous.title) {
            record(album.id, ActivityType.AlbumRenamed) { it.copy(title = checked.title, previousTitle = previous.title) }
        }
        if (checked.date != previous.date) record(album.id, ActivityType.AlbumDate) { it.copy(date = checked.date) }
        return changed.toAlbum()
    }

    override suspend fun setCover(albumId: String, photoId: String): Album {
        stored(albumId, photoId)
        return change(albumId) { it.copy(coverPhotoId = photoId) }.toAlbum()
    }

    override suspend fun deleteAlbum(album: Album): Deletion {
        albums.find { it.id == album.id }?.run { forget((photos + bin.map { it.stored }).map { it.photo.id }) }
        albums = albums.filter { it.id != album.id }
        log.remove(album.id)
        return Deletion()
    }

    override suspend fun album(id: String): Album = find(id).toAlbum()

    override suspend fun resolveAlbumAlias(alias: String): String = throw GalleryException(Problem.Failed(404, null))

    override suspend fun members(albumId: String): List<Member> = find(albumId).members

    override suspend fun addMember(albumId: String, input: MemberInput): Member {
        val email = input.email.trim()
        if (email.isEmpty()) reject("Enter an email address.")
        if (!EMAIL.matches(email)) reject("Enter a valid email address, such as name@example.com.")
        val known = find(albumId).members.withEmail(email)
        val name = input.name.trim().ifEmpty { known?.name ?: email }
        if (known != null) {
            if (known.isSelf) reject("You cannot add another membership for yourself.")
            if (name == known.name && input.role == known.role) throw GalleryException(
                Problem.Failed(409, "This person already has this role in this album. Nothing was changed.", ALREADY_MEMBER),
            )
            change(albumId) { album ->
                album.copy(members = album.members.map { if (it.id == known.id) it.copy(name = name) else it })
            }
            return setRole(albumId, known, input.role).copy(previousRole = known.role)
        }
        val member = Member(
            newId(), name, email, input.role, isSelf = false, etag = "", isPending = true, addedAt = Instant.now().toString(),
        )
        change(albumId) { it.copy(members = it.members + member) }
        record(albumId, ActivityType.MemberAdded) { it.copy(person = member.asUploader(), role = member.role) }
        return member
    }

    override suspend fun setRole(albumId: String, member: Member, role: Role): Member {
        val previous = member(albumId, member.id)
        if (previous.isSelf) reject("You cannot change your own role.")
        val changed = change(albumId) { album ->
            album.copy(members = album.members.map { if (it.id == member.id) it.copy(role = role) else it })
        }
        if (role != previous.role) record(albumId, ActivityType.MemberRole) {
            it.copy(person = previous.asUploader(), role = role, previousRole = previous.role)
        }
        return changed.members.first { it.id == member.id }
    }

    override suspend fun removeMember(albumId: String, member: Member) {
        val removed = member(albumId, member.id)
        if (removed.isSelf) reject("You cannot remove yourself.")
        change(albumId) { album -> album.copy(members = album.members.filter { it.id != member.id }) }
        record(albumId, ActivityType.MemberRemoved) { it.copy(person = removed.asUploader(), wasInvited = removed.isPending) }
    }

    override suspend fun activity(albumId: String, cursor: String?): ActivityPage {
        val album = find(albumId)
        return log.read(albumId, album.photos.map { it.photo.id }.toSet(), album.bin.map { it.stored.photo.id }.toSet())
    }

    override suspend fun markActivitySeen(albumId: String, latest: String): Album {
        log.see(albumId, latest)
        return find(albumId).toAlbum()
    }

    override suspend fun photos(albumId: String): List<Photo> = find(albumId).photos.map { responses.counted(it.photo) }

    override suspend fun photoDetails(albumId: String, photoId: String): PhotoDetails = stored(albumId, photoId).details

    override suspend fun photo(albumId: String, photoId: String): Photo = responses.counted(stored(albumId, photoId).photo)

    override suspend fun setPhotoDate(albumId: String, photoIds: List<String>, date: String) {
        val parts = date.split("-")
        val isValid = date.isEmpty() || DATE.matches(date) &&
            partialDate(parts[0], parts.getOrNull(1)?.toInt(), parts.getOrNull(2)?.toInt()) != null
        if (!isValid) reject("Enter a past year, month or day (yyyy, yyyy-mm or yyyy-mm-dd), or clear the date.")
        photoIds.forEach { stored(albumId, it) }
        changePhotos(albumId, photoIds) { it.copy(date = date) }
    }

    override suspend fun describePhoto(albumId: String, photoId: String, description: Description): Photo {
        val caption = description.caption.trim()
        val tags = uniqueTags(description.tags.map(::tidyTag).filter { it.isNotEmpty() })
        if (caption.length > CAPTION_LIMIT) reject("A caption can have up to $CAPTION_LIMIT characters.")
        if (tags.size > TAG_LIMIT) reject("A photo can have up to $TAG_LIMIT tags.")
        if (tags.any { it.length > TAG_LENGTH || "," in it }) reject("A tag can have up to $TAG_LENGTH characters and no commas.")
        val latest = stored(albumId, photoId).photo.description ?: Description(canEdit = true)
        if (latest.version != description.version) throw GalleryException(Problem.DescriptionChanged(latest))
        changePhotos(albumId, listOf(photoId)) {
            it.copy(description = latest.copy(caption = caption, tags = tags, version = latest.version + 1))
        }
        return photo(albumId, photoId)
    }

    override suspend fun editPhoto(albumId: String, photoId: String, edit: PhotoEdit?, version: Int): Photo {
        val steps = edit?.run { copy(crop = crop.tidied()) }?.takeIf { it != NO_EDIT }
        val before = stored(albumId, photoId)
        val size = PhotoSize(before.photo.width, before.photo.height)
        val picture = steps?.let { render(before.original, size, it) }
        // The rest runs without a break, so nobody can change the photo in between.
        val latest = stored(albumId, photoId).photo
        if (latest.edit == steps) return photo(albumId, photoId)
        if ((latest.editVersion ?: 0) != version) throw GalleryException(Problem.PhotoEdited(latest))
        change(albumId) { album ->
            album.copy(
                photos = album.photos.map { if (it.photo.id == photoId) it.edited(steps, picture) else it },
                coverVersion = album.coverVersion + 1,
            )
        }
        return photo(albumId, photoId)
    }

    override suspend fun setFavorite(albumId: String, photoId: String, isFavorite: Boolean) {
        stored(albumId, photoId)
        changePhotos(albumId, listOf(photoId)) { it.copy(isFavorite = isFavorite) }
    }

    override suspend fun favorites(): List<Favorite> = albums.flatMap { album ->
        album.photos.map { it.photo }.filter { it.isFavorite == true }.map { Favorite(it, album.id, album.input.title) }
    }

    override suspend fun searchPhotos(query: SearchQuery, cursor: String?): SearchStep {
        val searched = searched(query.albumId)
        val selected = query.personId.takeIf(String::isNotEmpty)?.let { id ->
            albums.flatMap { album -> album.photos.flatMap { faces.searchPeopleIn(it.photo.id) } }
                .find { person -> person.id == id }
        }
        val wanted = selected?.let { query.copy(personId = it.searchId) } ?: query
        val found = searched.flatMap { album ->
            matchingPhotos(wanted, album.toAlbum(), album.photos.map { it.toSearch() })
                .map { Favorite(responses.counted(it), album.id, album.input.title) }
        }
        return SearchStep(found, searched.sumOf { it.photos.size }, cursor = null)
    }

    override suspend fun searchChoices(albumId: String, cursor: String?): ChoicesStep {
        val searched = searched(albumId)
        val photos = searched.flatMap { it.photos }.map { it.toSearch() }
        fun peopleOf(inAlbums: List<StoredAlbum>): List<AlbumPerson> = inAlbums.flatMap { album ->
            album.photos.flatMap { faces.searchPeopleIn(it.photo.id) }.map { person ->
                val searchId = if (inAlbums.size > 1) person.searchId else person.id
                val parts = listOf(AlbumPersonPart(person.id, person.name, album.id))
                AlbumPerson(searchId, person.name, album.id, parts.takeIf { searchId != person.id }.orEmpty())
            }
        }
        val connected = if (albumId.isEmpty()) emptyList()
        else (SearchChoices() + SearchChoices(people = peopleOf(albums))).people
        val choices = SearchChoices() + SearchChoices(
            photos.flatMap { it.photo.description?.tags.orEmpty() },
            photos.map { it.camera }.filter { it.isNotEmpty() },
            photos.mapNotNull { it.photo.uploader },
            peopleOf(searched).map { person ->
                connected.find { group -> group.people.any { it.id == person.id } }
                    ?.let { group -> person.copy(people = group.people, groupId = group.id) } ?: person
            },
        )
        return ChoicesStep(choices, cursor = null)
    }

    private fun searched(albumId: String) = albums.filter { albumId.isEmpty() || it.id == albumId }

    private fun StoredPhoto.toSearch() = SearchablePhoto(
        photo,
        camera = properties.find { it.first == CAMERA }?.second.orEmpty(),
        hasLocation = properties.any { it.first == LOCATION },
        people = faces.searchPeopleIn(photo.id),
    )

    override suspend fun addPhoto(
        albumId: String, batch: String, index: Int, file: UploadFile, sent: (Long) -> Unit,
    ): String {
        find(albumId)
        val used = albums.flatMap { album -> album.photos + album.bin.map { it.stored } }
            .sumOf { it.usedBytes + (it.edited?.bytes?.size ?: 0) }
        if (used + file.bytes.size > capacity) {
            reject("The demo has no memory left for this photo. Delete other photos first, also from the recycle bin.")
        }
        val details = inspect(file)
        val photo = Photo(
            newId(), file.name, canDelete = true, details.contentType,
            captured = details.properties.find { it.first == DATE_TAKEN }?.second.orEmpty().asCaptured(),
            fileDate = file.modified,
            uploadedAt = Instant.now().toString(),
            width = details.width,
            height = details.height,
            uploader = self,
            description = Description(canEdit = true),
            isFavorite = false,
            location = Coordinates.parse(details.properties.find { it.first == LOCATION }?.second),
        )
        val stored = StoredPhoto(photo, ++addedPhotos, details.properties, lazyOf(StoredFile(details, file.bytes)))
        change(albumId) { it.copy(photos = it.photos + stored) }
        log.addUpload(albumId, batch, photo.id)
        sent(file.bytes.size.toLong())
        return photo.id
    }

    override suspend fun deletePhoto(albumId: String, photoId: String): Deletion {
        val wasShown = find(albumId).photos.any { it.photo.id == photoId }
        change(albumId) { album ->
            val deleted = album.photos.filter { it.photo.id == photoId }.map { DeletedPhoto(it, name) }
            album.copy(
                photos = album.photos.filter { it.photo.id != photoId },
                bin = deleted + album.bin,
                coverPhotoId = album.coverPhotoId.takeIf { it != photoId },
            )
        }
        if (wasShown) record(albumId, ActivityType.PhotosBinned) { it.copy(photoIds = listOf(photoId)) }
        return Deletion()
    }

    override suspend fun movePhotos(albumId: String, photoIds: List<String>, targetId: String): Map<String, PhotoOutcome> {
        if (albumId == targetId) reject("Choose another album.")
        val source = find(albumId)
        val target = find(targetId)
        val chosen = source.photos.filter { it.photo.id in photoIds }
        val arrived = chosen.associate { photo ->
            photo.photo.id to photo.changed(number = ++addedPhotos) { it.copy(id = newId(), isFavorite = false) }
        }
        if (arrived.isNotEmpty()) {
            change(targetId) { it.copy(photos = it.photos + arrived.values) }
            change(albumId) { album ->
                album.copy(
                    photos = album.photos.filter { it.photo.id !in arrived },
                    coverPhotoId = album.coverPhotoId.takeIf { it !in arrived },
                )
            }
            arrived.forEach { (id, photo) -> moved[id] = PhotoPlace(targetId, photo.photo.id) }
            forget(arrived.keys.toList())
            record(albumId, ActivityType.PhotosMovedOut) {
                it.copy(count = arrived.size, otherAlbum = AlbumName(targetId, target.input.title))
            }
            record(targetId, ActivityType.PhotosMovedIn) { entry ->
                entry.copy(photoIds = arrived.values.map { it.photo.id }, otherAlbum = AlbumName(albumId, source.input.title))
            }
        }
        return photoIds.associateWith {
            if (moved[it]?.albumId == targetId) PhotoOutcome.Done else PhotoOutcome.Skipped(SkipReason.Gone)
        }
    }

    override suspend fun recycleBin(albumId: String): List<BinnedPhoto> = find(albumId).bin.map { it.toBinned() }

    override suspend fun restorePhoto(albumId: String, photoId: String) {
        val restored = binned(albumId, photoId)
        change(albumId) { album ->
            album.copy(photos = (album.photos + restored).sortedBy { it.number }, bin = album.bin.without(photoId))
        }
        record(albumId, ActivityType.PhotosRestored) { it.copy(photoIds = listOf(photoId)) }
    }

    /** Deletes what is kept apart from the photos. */
    private fun forget(photoIds: List<String>) {
        responses.forget(photoIds)
        faces.forget(photoIds)
        recognition.forget(photoIds)
    }

    override suspend fun deletePermanently(albumId: String, photoId: String): Deletion {
        binned(albumId, photoId)
        change(albumId) { album -> album.copy(bin = album.bin.without(photoId)) }
        forget(listOf(photoId))
        return Deletion()
    }

    override suspend fun emptyBin(albumId: String, until: String): Deletion {
        val latest = Instant.parse(until)
        val (kept, deleted) = find(albumId).bin.partition { it.deletedAt > latest }
        change(albumId) { album -> album.copy(bin = kept) }
        forget(deleted.map { it.stored.photo.id })
        return Deletion()
    }

    override suspend fun findPhotos(albumId: String, digests: Collection<String>): List<KnownPhoto> {
        val album = find(albumId)
        // Comparing a sample that nobody has looked at yet draws it.
        val known = withContext(Dispatchers.Default) {
            album.photos.map { KnownPhoto(it.digest, it.photo.id, it.photo.name) } +
                album.bin.map { KnownPhoto(it.stored.digest, it.stored.photo.id, it.stored.photo.name, inBin = true) }
        }
        return known.filter { it.digest in digests }.distinctBy(KnownPhoto::digest)
    }

    /**
     * Every variant of an unedited photo is the original, which the app scales down while it decodes it. An edited photo
     * has only one picture as well.
     */
    override fun photoReader() = PhotoReader { image ->
        val photo = if (image.isBinned) binned(image.albumId, image.photoId) else stored(image.albumId, image.photoId)
        val edited = photo.edited.takeIf { image.variant == PhotoVariant.Thumbnail || image.variant == PhotoVariant.Preview }
        (edited?.bytes ?: photo.bytes).inputStream().source().buffer()
    }

    private fun find(albumId: String): StoredAlbum =
        albums.find { it.id == albumId } ?: throw GalleryException(Problem.Failed(404, "This album no longer exists."))

    private fun stored(albumId: String, photoId: String): StoredPhoto =
        find(albumId).photos.find { it.photo.id == photoId } ?: throw GalleryException(missing(photoId))

    private fun missing(photoId: String): Problem {
        val place = generateSequence(moved[photoId]) { moved[it.photoId] }.lastOrNull()
        val isThere = place != null && albums.any { album -> album.id == place.albumId && album.photos.any { it.photo.id == place.photoId } }
        return if (isThere) Problem.Failed(404, "This photo was moved to another album.", PHOTO_MOVED, place)
        else Problem.Failed(404, "This photo no longer exists.")
    }

    private fun binned(albumId: String, photoId: String): StoredPhoto =
        find(albumId).bin.find { it.stored.photo.id == photoId }?.stored
            ?: throw GalleryException(Problem.Failed(404, "This photo is no longer in the recycle bin."))

    private fun List<DeletedPhoto>.without(photoId: String) = filter { it.stored.photo.id != photoId }

    private fun member(albumId: String, memberId: String): Member =
        find(albumId).members.find { it.id == memberId }
            ?: throw GalleryException(Problem.Failed(404, "This user is no longer in the album."))

    /** Adds what the user just did to the activity of the album. */
    private fun record(albumId: String, type: ActivityType, describe: (ActivityEntry) -> ActivityEntry) {
        log.add(albumId, describe(ActivityEntry(type, self)))
    }

    private fun change(albumId: String, change: (StoredAlbum) -> StoredAlbum): StoredAlbum {
        val changed = change(find(albumId))
        albums = albums.map { if (it.id == albumId) changed else it }
        return changed
    }

    private fun changePhotos(albumId: String, photoIds: List<String>, change: (Photo) -> Photo) = change(albumId) { album ->
        album.copy(photos = album.photos.map { if (it.photo.id in photoIds) it.changed(change = change) else it })
    }

    private fun StoredAlbum.toAlbum(): Album {
        val cover = photos.find { it.photo.id == coverPhotoId } ?: photos.firstOrNull()
        return Album(
            id,
            input.title,
            AlbumDetails(
                role = Role.Admin,
                description = input.description,
                location = input.location,
                date = input.date.takeIf { it.isNotEmpty() }?.let(LocalDate::parse),
                photoCount = photos.size,
                coverPhotoId = cover?.photo?.id,
                createdAt = createdAt,
                binDays = BIN_DAYS,
                responses = DemoResponses.RULES,
                faces = DemoFaces.RULES,
                recognition = RecognitionRules(FaceModels.VERSION, isRecognitionOn),
                activityDays = ACTIVITY_DAYS,
                newActivity = log.isNew(id),
                movePhotos = MOVE_PHOTOS,
                editPhotos = true,
                coverVersion = coverVersion,
            ),
        )
    }

    private fun AlbumInput.checked(): AlbumInput {
        val checked = AlbumInput(title.trim(), description.trim(), location.trim(), date.trim())
        if (checked.title.isEmpty()) reject("Enter an album title.")
        try {
            if (checked.date.isNotEmpty()) LocalDate.parse(checked.date)
        } catch (_: DateTimeParseException) {
            reject("Enter a valid ISO date (yyyy-mm-dd) or clear it.")
        }
        return checked
    }

    private fun admin() = Member(newId(), name, email, Role.Admin, isSelf = true, etag = "")

    private fun newId() = GalleryLink.DEMO_PREFIX + UUID.randomUUID()

    private fun reject(message: String): Nothing = throw GalleryException(Problem.Failed(400, message))
}
