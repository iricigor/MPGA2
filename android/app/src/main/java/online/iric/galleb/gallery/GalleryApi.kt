package online.iric.galleb.gallery

import java.io.IOException
import java.time.DateTimeException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import kotlinx.serialization.encodeToString
import online.iric.galleb.recognition.FaceData
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceModels
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.NamingResult
import online.iric.galleb.recognition.PendingScans
import online.iric.galleb.recognition.Recognized
import online.iric.galleb.recognition.RecognizedFace
import online.iric.galleb.recognition.RecognizedPhoto
import online.iric.galleb.recognition.RecognitionRules
import online.iric.galleb.recognition.ScannedFace
import online.iric.galleb.recognition.SkippedFace
import online.iric.galleb.recognition.SwitchResult

/**
 * Reads the gallery as the signed-in user. Every failure is a [GalleryException].
 *
 * @param token returns null when nobody is signed in, and throws [IOException] when it cannot tell.
 */
class GalleryApi(
    private val origin: HttpUrl,
    http: OkHttpClient,
    private val token: suspend (fresh: Boolean) -> String?,
) : GallerySource {
    private val photoHttp = http
    private val http = http.newBuilder().callTimeout(Duration.ofSeconds(30)).build()
    private val storageHttp = http.newBuilder().callTimeout(Duration.ofSeconds(120))
        .readTimeout(Duration.ofSeconds(120)).build()

    /** The first search after a break waits until the service has loaded what it needs. */
    private val guessHttp = http.newBuilder().callTimeout(Duration.ofSeconds(60))
        .readTimeout(Duration.ofSeconds(60)).build()

    /**
     * Uploads have a dispatcher of their own: it runs only a few requests to one server at a time, and long uploads
     * would hold up all others.
     */
    private val uploadHttp = http.newBuilder()
        .dispatcher(Dispatcher().apply { maxRequestsPerHost = MOST_UPLOADS })
        .callTimeout(Duration.ofMillis(UPLOAD_TIMEOUT)).readTimeout(Duration.ofMillis(UPLOAD_TIMEOUT))
        // Several uploads share a slow line, so the default of 10 seconds is too short for some of them.
        .writeTimeout(Duration.ofSeconds(60)).build()
    private val json = Json { ignoreUnknownKeys = true }
    override var canCreateAlbums: Boolean = false
        private set

    override val responses: PhotoResponses = Responses()
    override val faces: PhotoFaces = Faces()
    override val overview: PhotoOverview = Overview()
    override val recognition: FaceRecognition = Recognition()
    override val guesses: PhotoGuesses = Guesses()

    suspend fun albums(): List<Album> = albumListing().items

    override suspend fun albumListing(): AlbumListing {
        canCreateAlbums = false
        var canCreate = false
        var canViewStorage = false
        var hasFavorites = false
        var hasSearch = false
        var hasOverview = false
        val items = list(url("albums")) {
            val page = json.decodeFromString<Page<AlbumJson>>(it)
            canCreate = canCreate || page.canCreate == true
            hasFavorites = hasFavorites || page.favorites == true
            hasSearch = hasSearch || page.search == true
            hasOverview = hasOverview || page.overview == true
            val storage = page.canViewStorage as? JsonPrimitive
            canViewStorage = storage != null && !storage.isString && storage.booleanOrNull == true
            page.map(AlbumJson::toAlbum)
        }.distinctBy(Album::id)
        canCreateAlbums = canCreate
        return AlbumListing(items, canCreate, canViewStorage, hasFavorites, hasSearch, hasOverview)
    }

    override suspend fun storage(): StorageUsage =
        get(url("storage"), storageHttp) { json.decodeFromString<StorageUsage>(it).validated() }

    override suspend fun members(albumId: String): List<Member> =
        list(url("albums", albumId, "users")) { json.decodeFromString<Page<Member>>(it) }.distinctBy(Member::id)

    override suspend fun createAlbum(input: AlbumInput): Album =
        change(url("albums"), "POST", jsonBody(input)) { json.decodeFromString<AlbumJson>(it).toAlbum() }

    override suspend fun updateAlbum(album: Album, input: AlbumInput): Album =
        change(url("albums", album.id), "PATCH", jsonBody(input), album.details?.etag) {
            json.decodeFromString<AlbumJson>(it).toAlbum()
        }

    override suspend fun setCover(albumId: String, photoId: String): Album =
        change(url("albums", albumId, "cover"), "PUT", jsonBody(CoverInput(photoId))) {
            json.decodeFromString<AlbumJson>(it).toAlbum()
        }

    override suspend fun deleteAlbum(album: Album): Deletion = try {
        change(url("albums", album.id), "DELETE", etag = album.details?.etag) {
            if (it.isBlank() || it == "null") Deletion() else json.decodeFromString<Deletion>(it)
        }
    } catch (e: GalleryException) {
        if ((e.problem as? Problem.Failed)?.status == 404) Deletion() else throw e
    }

    override suspend fun deletePhoto(albumId: String, photoId: String): Deletion =
        change(url("albums", albumId, "photos", photoId), "DELETE") { json.decodeFromString<Deletion>(it) }

    override suspend fun movePhotos(albumId: String, photoIds: List<String>, targetId: String): Map<String, PhotoOutcome> =
        change(url("albums", albumId, "move"), "POST", jsonBody(MoveInput(photoIds, targetId))) { body ->
            json.decodeFromString<Page<MovedJson>>(body).items.associate { it.id to it.toOutcome() }
        }

    override suspend fun recycleBin(albumId: String): List<BinnedPhoto> =
        list(url("albums", albumId, "bin")) { body ->
            // Read twice, because a binned photo is a photo with a few more fields.
            val photos = json.decodeFromString<Page<PhotoJson>>(body)
            val deletions = json.decodeFromString<Page<BinnedJson>>(body).items
            Page(photos.items.zip(deletions) { photo, deletion -> deletion.of(photo.toPhoto()) }, photos.cursor)
        }.distinctBy { it.photo.id }.sortedByDescending(BinnedPhoto::deletedAt)

    override suspend fun restorePhoto(albumId: String, photoId: String) =
        change(url("albums", albumId, "bin", photoId, "restore"), "POST", "{}".toRequestBody(JSON)) { }

    override suspend fun deletePermanently(albumId: String, photoId: String): Deletion =
        change(url("albums", albumId, "bin", photoId), "DELETE") { json.decodeFromString<Deletion>(it) }

    override suspend fun emptyBin(albumId: String, until: String): Deletion {
        val target = url("albums", albumId, "bin").newBuilder().addQueryParameter("until", until).build()
        var isPending = false
        do {
            // The service deletes a limited number of photos at once.
            val result = change(target, "DELETE") { json.decodeFromString<BinDeletionJson>(it) }
            isPending = isPending || result.cleanupPending
        } while (result.remaining)
        return Deletion(isPending)
    }

    override suspend fun findPhotos(albumId: String, digests: Collection<String>): List<KnownPhoto> =
        digests.distinct().chunked(MAX_COMPARED_FILES).flatMap { some ->
            change(url("albums", albumId, "duplicates"), "POST", jsonBody(DigestsInput(some))) { body ->
                json.decodeFromString<Page<KnownJson>>(body).items.map(KnownJson::toKnown)
            }
        }

    override suspend fun addMember(albumId: String, input: MemberInput): Member =
        change(url("albums", albumId, "users"), "POST", jsonBody(input)) { json.decodeFromString<Member>(it) }

    override suspend fun setRole(albumId: String, member: Member, role: Role): Member =
        change(url("albums", albumId, "users", member.id), "PATCH", jsonBody(RoleInput(role)), member.etag) {
            json.decodeFromString<Member>(it)
        }

    override suspend fun removeMember(albumId: String, member: Member) {
        change(url("albums", albumId, "users", member.id), "DELETE", etag = member.etag) { Unit }
    }

    override suspend fun activity(albumId: String, cursor: String?): ActivityPage {
        val target = url("albums", albumId, "activity").newBuilder()
        if (cursor != null) target.addQueryParameter("cursor", cursor)
        return get(target.build()) { json.decodeFromString<ActivityPageJson>(it).toPage() }
    }

    override suspend fun markActivitySeen(albumId: String, latest: String): Album =
        change(url("albums", albumId, "activity"), "PUT", jsonBody(SeenInput(latest))) {
            json.decodeFromString<AlbumJson>(it).toAlbum()
        }

    override suspend fun addPhoto(
        albumId: String, batch: String, index: Int, file: UploadFile, sent: (Long) -> Unit,
    ): String = upload(albumId, batch, index, file.name, file.body(sent), file.modified)

    override fun photoReader(): PhotoReader = PhotoDownloads(PhotoLinks(::photoLink), photoHttp)

    suspend fun upload(
        albumId: String, batch: String, index: Int, name: String, body: RequestBody, modified: String = "",
    ): String {
        val target = url("albums", albumId, "photos").newBuilder()
            .addQueryParameter("batch", batch).addQueryParameter("index", index.toString())
        if (modified.isNotEmpty()) target.addQueryParameter("modified", modified)
        val encodedName = java.net.URLEncoder.encode(name, "UTF-8").replace("+", "%20")
        return change(target.build(), "POST", body, photoName = encodedName, client = uploadHttp) {
            json.decodeFromString<UploadedJson>(it).id
        }
    }

    private inline fun <reified T> jsonBody(value: T): RequestBody =
        json.encodeToString(value).toRequestBody(JSON)

    override suspend fun album(id: String): Album =
        get(url("albums", id)) { json.decodeFromString<AlbumJson>(it).toAlbum() }

    override suspend fun resolveAlbumAlias(alias: String): String =
        get(url("a", alias)) { json.decodeFromString<AlbumAliasJson>(it).id }

    override suspend fun photos(albumId: String): List<Photo> =
        list(url("albums", albumId, "photos")) { json.decodeFromString<Page<PhotoJson>>(it).map(PhotoJson::toPhoto) }
            .distinctBy(Photo::id)

    override suspend fun photoList(albumId: String): List<Photo> = try {
        list(url("albums", albumId, "photo-list")) { json.decodeFromString<Page<ListedPhotoJson>>(it).map(ListedPhotoJson::toPhoto) }
            .distinctBy(Photo::id)
    } catch (e: GalleryException) {
        // While the gallery service is being updated, an older one may still answer.
        if (e.unknownOperation == null) throw e
        photos(albumId)
    }

    override suspend fun detailedPhotos(albumId: String, photoIds: List<String>): List<DetailedPhoto> =
        change(url("albums", albumId, "photo-list"), "POST", jsonBody(PhotosInput(photoIds))) { body ->
            json.decodeFromString<Page<PhotoJson>>(body).items.map { DetailedPhoto(it.toPhoto(), it.thumbnail?.toLink()) }
        }

    override suspend fun photo(albumId: String, photoId: String): Photo =
        get(url("albums", albumId, "photos", photoId)) { json.decodeFromString<PhotoJson>(it).toPhoto() }

    override suspend fun setPhotoDate(albumId: String, photoIds: List<String>, date: String) = try {
        photoIds.chunked(MAX_DATED_PHOTOS).forEach { ids ->
            change(url("albums", albumId, "photos"), "PATCH", jsonBody(DateInput(ids, date))) { }
        }
    } catch (e: GalleryException) {
        val status = e.unknownOperation ?: throw e
        throw GalleryException(Problem.Failed(status, DATES_NOT_SUPPORTED), e)
    }

    override suspend fun describePhoto(albumId: String, photoId: String, description: Description): Photo {
        val input = DescriptionInput(description.caption, description.tags, description.version)
        return try {
            change(url("albums", albumId, "photos", photoId, "description"), "PUT", jsonBody(input)) {
                json.decodeFromString<DescribedJson>(it).photo.toPhoto()
            }
        } catch (e: GalleryException) {
            if ((e.problem as? Problem.Failed)?.code != "description_changed") throw e
            val latest = photo(albumId, photoId).description ?: throw e
            throw GalleryException(Problem.DescriptionChanged(latest), e)
        }
    }

    override suspend fun editPhoto(albumId: String, photoId: String, edit: PhotoEdit?, version: Int): Photo = try {
        // The service creates the new picture while the app waits.
        change(
            url("albums", albumId, "photos", photoId, "edit"), "PUT", jsonBody(EditInput(edit, version)), client = storageHttp,
        ) { json.decodeFromString<DescribedJson>(it).photo.toPhoto() }
    } catch (e: GalleryException) {
        if ((e.problem as? Problem.Failed)?.code != PHOTO_EDITED) throw e
        throw GalleryException(Problem.PhotoEdited(photo(albumId, photoId)), e)
    }

    override suspend fun setFavorite(albumId: String, photoId: String, isFavorite: Boolean) {
        val target = url("albums", albumId, "photos", photoId, "favorite")
        if (isFavorite) change(target, "PUT", "{}".toRequestBody(JSON)) { } else change(target, "DELETE") { }
    }

    override suspend fun favorites(): List<Favorite> =
        list(url("favorites"), ::photosOfAlbums).distinctBy { it.photo.id }

    private fun photosOfAlbums(body: String): Page<Favorite> {
        // Read twice, because such a photo is a photo with a few more fields.
        val photos = json.decodeFromString<Page<PhotoJson>>(body)
        val places = json.decodeFromString<Page<FavoriteJson>>(body).items
        val items = photos.items.zip(places) { photo, place ->
            Favorite(photo.toPhoto(), place.albumId, place.albumTitle, MatchStrength.of(place.match))
        }
        return Page(
            items, photos.cursor, checked = photos.checked, waiting = photos.waiting, understood = photos.understood, nextMatch = photos.nextMatch,
        )
    }

    override suspend fun searchPhotos(query: SearchQuery, cursor: String?): SearchStep {
        val target = url("search").newBuilder().addQueryParameter("zone", ZoneId.systemDefault().id)
        listOf(
            "q" to query.text, "album" to query.albumId, "from" to query.from, "to" to query.to, "uploader" to query.uploaderId,
            "person" to query.personId, "tag" to query.tag, "camera" to query.camera,
            "location" to if (query.hasLocation) "1" else "", "favorite" to if (query.isFavorite) "1" else "",
            "cursor" to cursor.orEmpty(),
        ).forEach { (name, value) -> if (value.isNotEmpty()) target.addQueryParameter(name, value) }
        return get(target.build()) { body ->
            val page = photosOfAlbums(body)
            SearchStep(page.items, requireNotNull(page.checked), page.cursor?.ifEmpty { null })
        }
    }

    override suspend fun searchChoices(albumId: String, cursor: String?): ChoicesStep {
        val target = url("search").newBuilder().addQueryParameter("choices", "1")
        if (albumId.isNotEmpty()) target.addQueryParameter("album", albumId)
        if (cursor != null) target.addQueryParameter("cursor", cursor)
        return get(target.build()) { json.decodeFromString<ChoicesJson>(it).toStep() }
    }

    override suspend fun photoDetails(albumId: String, photoId: String): PhotoDetails =
        get(url("albums", albumId, "photos", photoId)) {
            json.decodeFromString<PhotoDetailsJson>(it).toDetails()
        }

    suspend fun photoLink(image: PhotoImage): PhotoLink =
        get(url("albums", image.albumId, if (image.isBinned) "bin" else "photos", image.photoId, image.variant.path)) {
            json.decodeFromString<PhotoLinkJson>(it).toLink()
        }

    private fun url(vararg path: String): HttpUrl =
        origin.newBuilder().addPathSegment("api").apply { path.forEach(::addPathSegment) }.build()

    private suspend fun <T> list(url: HttpUrl, read: (String) -> Page<T>): List<T> {
        val items = mutableListOf<T>()
        val cursors = mutableSetOf<String>()
        var cursor = ""
        do {
            val pageUrl = url.newBuilder().addQueryParameter("limit", "50")
            if (cursor.isNotEmpty()) pageUrl.addQueryParameter("cursor", cursor)
            val page = get(pageUrl.build(), read = read)
            items += page.items
            cursor = page.cursor.orEmpty()
            if (cursor.isNotEmpty() && !cursors.add(cursor)) throw GalleryException(Problem.InvalidResponse)
        } while (cursor.isNotEmpty())
        return items
    }

    private suspend fun <T> get(url: HttpUrl, client: OkHttpClient = http, read: (String) -> T): T {
        return change(url, "GET", client = client, read = read)
    }

    private suspend fun <T> change(
        url: HttpUrl, method: String, body: RequestBody? = null, etag: String? = null,
        photoName: String? = null, client: OkHttpClient = http, read: (String) -> T,
    ): T {
        val request = Request.Builder().url(url).method(method, body)
        etag?.let { request.header("If-Match", it) }
        photoName?.let { request.header("X-Photo-Name", it) }
        var reply = send(request, fresh = false, client)
        // The token may have expired on the way, or a new one may reflect a change to the session.
        if (reply.status == 401) reply = send(request, fresh = true, client)
        if (reply.status !in 200..299) throw GalleryException(problem(reply))
        return try {
            read(reply.body)
        } catch (e: IllegalArgumentException) {
            throw GalleryException(Problem.InvalidResponse, e)
        } catch (e: DateTimeException) {
            throw GalleryException(Problem.InvalidResponse, e)
        } catch (e: ArithmeticException) {
            throw GalleryException(Problem.InvalidResponse, e)
        }
    }

    private suspend fun send(builder: Request.Builder, fresh: Boolean, client: OkHttpClient): Reply = try {
        val bearer = token(fresh) ?: throw GalleryException(Problem.SignedOut(null))
        val request = builder.header("Authorization", "Bearer $bearer").build()
        client.newCall(request).await { Reply(it.code, it.body.string()) }
    } catch (e: IOException) {
        throw GalleryException(Problem.Offline, e)
    }

    private fun problem(reply: Reply): Problem {
        val error = try {
            json.decodeFromString<ErrorJson>(reply.body)
        } catch (_: IllegalArgumentException) {
            null
        }
        return when {
            reply.status == 401 -> Problem.SignedOut(error?.error)
            reply.status == 403 && error?.code == "no_membership" -> Problem.NoAccess
            else -> Problem.Failed(reply.status, error?.error, error?.code, error?.movedTo)
        }
    }

    private class Reply(val status: Int, val body: String)

    private inner class Responses : PhotoResponses {
        override suspend fun reactions(albumId: String, photoId: String): Reactions =
            get(url("albums", albumId, "reactions", photoId)) { json.decodeFromString<Reactions>(it) }

        override suspend fun react(albumId: String, photoId: String, reaction: String?): Reactions {
            val target = url("albums", albumId, "reactions", photoId)
            val read = { body: String -> json.decodeFromString<Reactions>(body) }
            return if (reaction == null) change(target, "DELETE", read = read)
            else change(target, "PUT", jsonBody(ReactionInput(reaction)), read = read)
        }

        override suspend fun comments(albumId: String, photoId: String, cursor: String?): CommentPage {
            val target = url("albums", albumId, "comments", photoId).newBuilder()
            if (cursor != null) target.addQueryParameter("cursor", cursor)
            return get(target.build()) { json.decodeFromString<CommentPage>(it) }
        }

        override suspend fun addComment(albumId: String, photoId: String, text: String, requestId: String): PhotoComment =
            change(url("albums", albumId, "comments", photoId), "POST", jsonBody(NewCommentInput(text, requestId))) {
                json.decodeFromString<PhotoComment>(it)
            }

        override suspend fun editComment(albumId: String, photoId: String, commentId: String, text: String): PhotoComment =
            change(url("albums", albumId, "comments", photoId, commentId), "PATCH", jsonBody(CommentInput(text))) {
                json.decodeFromString<PhotoComment>(it)
            }

        override suspend fun deleteComment(albumId: String, photoId: String, commentId: String) =
            change(url("albums", albumId, "comments", photoId, commentId), "DELETE") { }
    }

    private inner class Faces : PhotoFaces {
        override suspend fun people(albumId: String): List<Person> =
            get(url("albums", albumId, "faces")) { json.decodeFromString<Page<Person>>(it).items }

        override suspend fun person(albumId: String, personId: String): Person =
            get(url("albums", albumId, "faces", personId)) { json.decodeFromString<Person>(it) }

        override suspend fun rename(albumId: String, personId: String, name: String): Person =
            change(url("albums", albumId, "faces", personId), "PATCH", jsonBody(PersonInput(name))) {
                json.decodeFromString<PersonJson>(it).person
            }

        override suspend fun merge(albumId: String, personId: String, into: String): Person =
            change(url("albums", albumId, "faces", personId, "merge"), "POST", jsonBody(MergeInput(into))) {
                json.decodeFromString<PersonJson>(it).person
            }

        override suspend fun remove(albumId: String, personId: String): Deletion =
            change(url("albums", albumId, "faces", personId), "DELETE") { json.decodeFromString<Deletion>(it) }

        override suspend fun tags(albumId: String, photoId: String): List<FaceTag> =
            get(url("albums", albumId, "face-tags", photoId)) { json.decodeFromString<Page<FaceTag>>(it).items }

        override suspend fun addTag(
            albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String, editVersion: Int?,
            join: PersonPlace?,
        ): TagChange {
            val input = TagInput(name, area, requestId, editVersion.takeIf { area != null }, join)
            return change(url("albums", albumId, "face-tags", photoId), "POST", jsonBody(input), read = ::tagChange)
        }

        override suspend fun changeTag(
            albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?, editVersion: Int?,
            join: PersonPlace?,
        ): TagChange {
            val input = TagChangeInput(name, area, editVersion.takeIf { area != null }, join)
            return change(url("albums", albumId, "face-tags", photoId, tagId), "PATCH", jsonBody(input), read = ::tagChange)
        }

        override suspend fun removeTag(albumId: String, photoId: String, tagId: String): TagChange =
            change(url("albums", albumId, "face-tags", photoId, tagId), "DELETE", read = ::tagChange)

        override suspend fun offers(albumId: String, personId: String?): List<Offer> {
            val people = url("albums", albumId, "people").newBuilder()
            if (personId != null) people.addQueryParameter("person", personId)
            return get(people.build()) { json.decodeFromString<Page<Offer>>(it).items }
        }

        override suspend fun join(albumId: String, personId: String, other: PersonPlace): Person =
            change(url("albums", albumId, "faces", personId, "join"), "POST", jsonBody(other)) {
                json.decodeFromString<PersonJson>(it).person
            }

        override suspend fun separate(albumId: String, personId: String): Person =
            change(url("albums", albumId, "faces", personId, "separate"), "POST", "{}".toRequestBody(JSON)) {
                json.decodeFromString<PersonJson>(it).person
            }

        override suspend fun everybody(): Everybody = get(url("people")) { body ->
            json.decodeFromString<Everybody>(body).also { (humans, different) ->
                if (humans.any { it.people.isEmpty() } || different.any { it.size != 2 || it.any { index -> index !in humans.indices } }) {
                    throw GalleryException(Problem.InvalidResponse)
                }
            }
        }

        override suspend fun different(albumId: String, personId: String, other: PersonPlace) =
            change(url("albums", albumId, "faces", personId, "different"), "POST", jsonBody(other)) { }

        override suspend fun correct(albumId: String, personId: String, photoIds: List<String>, to: NewName?): List<Correction> =
            change(url("albums", albumId, "faces", personId, "correct"), "POST", jsonBody(CorrectionInput(photoIds, to))) {
                json.decodeFromString<CorrectionsJson>(it).items
            }

        private fun tagChange(body: String): TagChange = json.decodeFromString<TagsJson>(body).run { TagChange(items, album.toAlbum()) }
    }

    private inner class Overview : PhotoOverview {
        override suspend fun step(cursor: String?): OverviewStep = step("zone", ZoneId.systemDefault().id, cursor)

        override suspend fun onThisDay(today: LocalDate): List<OverviewPhoto> {
            val photos = mutableListOf<OverviewPhoto>()
            var cursor: String? = null
            do {
                val step = step("onThisDay", today.toString(), cursor)
                if (step.cursor != null && step.cursor == cursor) throw GalleryException(Problem.InvalidResponse)
                photos += step.photos
                cursor = step.cursor
            } while (cursor != null)
            return photos.distinctBy(OverviewPhoto::id)
        }

        override suspend fun open(photos: List<OverviewPhoto>): List<Favorite> =
            change(url("overview"), "POST", jsonBody(OpenInput(photos.map { PhotoPlace(it.albumId, it.id) })), read = ::photosOfAlbums).items

        private suspend fun step(name: String, value: String, cursor: String?): OverviewStep {
            val target = url("overview").newBuilder().addQueryParameter(name, value)
            if (cursor != null) target.addQueryParameter("cursor", cursor)
            return get(target.build()) { json.decodeFromString<OverviewJson>(it).toStep() }
        }
    }

    private inner class Recognition : FaceRecognition {
        override suspend fun switch(albumId: String, on: Boolean): SwitchResult {
            val input = SwitchInput(on, FaceModels.VERSION.takeIf { on })
            return change(url("albums", albumId, "recognition"), "PUT", jsonBody(input)) {
                json.decodeFromString<SwitchJson>(it).run { SwitchResult(album.toAlbum(), cleanupPending) }
            }
        }

        override suspend fun read(albumId: String): Recognized {
            val photos = mutableListOf<RecognizedPhoto>()
            var after = ""
            while (true) {
                val page = get(url("albums", albumId, "recognition").newBuilder().addQueryParameter("after", after).build()) {
                    json.decodeFromString<RecognizedJson>(it).run { Recognized(items.map(RecognizedPhotoJson::toPhoto), people) to next }
                }
                photos += page.first.photos
                val next = page.second ?: return Recognized(photos, page.first.people)
                if (next <= after) throw GalleryException(Problem.InvalidResponse)
                after = next
            }
        }

        override suspend fun pending(albumId: String): PendingScans =
            get(url("albums", albumId, "recognition", "pending")) { json.decodeFromString<PendingJson>(it) }
                .run { PendingScans(items, canScan) }

        override suspend fun save(albumId: String, photoId: String, faces: List<ScannedFace>) {
            val input = ScanInput(FaceModels.VERSION, faces.map { ScannedJson(it.area.rounded(), it.data.encode()) })
            change(url("albums", albumId, "recognition", "photos", photoId), "PUT", jsonBody(input)) { }
        }

        override suspend fun name(albumId: String, name: String, faces: List<FaceKey>): NamingResult =
            decide(faces) { change(url("albums", albumId, "recognition", "names"), "POST", jsonBody(NamesInput(name, it)), read = ::decisions) }

        override suspend fun reject(albumId: String, personId: String, faces: List<FaceKey>, personAlbumId: String?): NamingResult =
            decide(faces) {
                val input = RejectionsInput(personId, it, personAlbumId)
                change(url("albums", albumId, "recognition", "rejections"), "POST", jsonBody(input), read = ::decisions)
            }

        private suspend fun decide(faces: List<FaceKey>, send: suspend (List<FaceKey>) -> NamingResult): NamingResult =
            faces.chunked(MAX_CHOSEN_FACES).map { send(it) }.reduce { sum, part ->
                NamingResult(sum.done + part.done, sum.skipped + part.skipped, part.album, part.person ?: sum.person)
            }

        private fun decisions(body: String): NamingResult = json.decodeFromString<DecisionsJson>(body).toResult()
    }

    private inner class Guesses : PhotoGuesses {
        override suspend fun find(text: String, albumId: String, cursor: String?): GuessStep {
            val target = url("photo-search").newBuilder().addQueryParameter("q", text)
            if (albumId.isNotEmpty()) target.addQueryParameter("album", albumId)
            if (cursor != null) target.addQueryParameter("cursor", cursor)
            return get(target.build(), guessHttp) { body ->
                val page = photosOfAlbums(body)
                GuessStep(page.items, requireNotNull(page.waiting), page.cursor?.ifEmpty { null }, page.understood, MatchStrength.of(page.nextMatch))
            }
        }

        override suspend fun switch(albumId: String, isOn: Boolean): SwitchResult =
            change(url("albums", albumId, "photo-search"), "PUT", jsonBody(SwitchInput(isOn))) {
                json.decodeFromString<SwitchJson>(it).run { SwitchResult(album.toAlbum(), cleanupPending) }
            }

        override suspend fun progress(albumId: String): PhotoSearchProgress =
            get(url("albums", albumId, "photo-search")) { json.decodeFromString<PhotoSearchProgress>(it) }
    }
}

@Serializable
private class Page<T>(
    val items: List<T>,
    val cursor: String? = null,
    val canCreate: Boolean? = null,
    val canViewStorage: JsonElement? = null,
    val favorites: Boolean? = null,
    val search: Boolean? = null,
    val overview: Boolean? = null,
    val checked: Int? = null,
    val waiting: Int? = null,
    val understood: String? = null,
    val nextMatch: String? = null,
) {
    fun <R> map(transform: (T) -> R) = Page(items.map(transform), cursor)
}

@Serializable
private class AlbumAliasJson(val id: String)

@Serializable
private class AlbumJson(
    val id: String,
    val title: String,
    val role: Role?,
    val description: String? = null,
    val location: String? = null,
    val date: String? = null,
    val photoCount: Int? = null,
    val coverPhotoId: String? = null,
    val etag: String = "",
    val createdAt: String? = null,
    val binDays: Int = 0,
    val responses: ResponseRules? = null,
    val activityDays: Int = 0,
    val newActivity: Boolean = false,
    val faces: FaceRules? = null,
    val movePhotos: Int = 0,
    val editPhotos: Boolean = false,
    val coverVersion: Int = 0,
    val photoList: Int = 0,
    val recognition: RecognitionRules? = null,
    val photoSearch: PhotoSearchRules? = null,
    val alias: String? = null,
) {
    fun toAlbum() = Album(id, title, role?.let(::details), alias)

    private fun details(role: Role) = AlbumDetails(
        role = role,
        description = requireNotNull(description),
        location = requireNotNull(location),
        date = requireNotNull(date).takeIf { it.isNotEmpty() }?.let(LocalDate::parse),
        photoCount = requireNotNull(photoCount),
        coverPhotoId = coverPhotoId,
        etag = etag,
        createdAt = createdAt,
        binDays = binDays,
        responses = responses,
        activityDays = activityDays,
        newActivity = newActivity,
        faces = faces,
        recognition = recognition,
        photoSearch = photoSearch,
        movePhotos = movePhotos,
        editPhotos = editPhotos,
        coverVersion = coverVersion,
        photoList = photoList,
    )
}

@Serializable
private class PhotoJson(
    val id: String,
    val name: String,
    val canDelete: Boolean = false,
    val contentType: String? = null,
    val date: String = "",
    val fileDate: String = "",
    val uploadedAt: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val digest: String = "",
    val properties: List<List<String>> = emptyList(),
    val uploader: Uploader? = null,
    val caption: String? = null,
    val tags: List<String> = emptyList(),
    val descriptionVersion: Int = 0,
    val canDescribe: Boolean = false,
    val favorite: Boolean? = null,
    val reactionCount: Int = 0,
    val commentCount: Int = 0,
    val size: Long = 0,
    val edit: JsonElement? = null,
    val editVersion: Int? = null,
    val shownWidth: Int = 0,
    val shownHeight: Int = 0,
    val thumbnail: PhotoLinkJson? = null,
) {
    fun toPhoto() = Photo(
        id, name, canDelete, contentType, date,
        captured = properties.find { it.firstOrNull() == DATE_TAKEN }?.getOrNull(1).orEmpty().asCaptured(),
        fileDate, uploadedAt, width, height, uploader, digest,
        description = caption?.let { Description(it, tags, descriptionVersion, canDescribe) },
        isFavorite = favorite,
        reactionCount = reactionCount,
        commentCount = commentCount,
        size = size,
        location = Coordinates.parse(properties.find { it.firstOrNull() == LOCATION }?.getOrNull(1)),
        edit = edit?.let(::readEdit),
        editVersion = editVersion,
        shownWidth = shownWidth,
        shownHeight = shownHeight,
    )
}

/** A photo in the short list of an album, which leaves out what is empty. */
@Serializable
private class ListedPhotoJson(
    val id: String,
    val date: String = "",
    val captured: String = "",
    val fileDate: String = "",
    val uploadedAt: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val shownWidth: Int = 0,
    val shownHeight: Int = 0,
    val editVersion: Int = 0,
    val location: List<Double>? = null,
    val tags: List<String> = emptyList(),
) {
    fun toPhoto() = Photo(
        id, name = "", date = date, captured = captured.asCaptured(), fileDate = fileDate, uploadedAt = uploadedAt,
        width = width, height = height, location = coordinatesOf(location), editVersion = editVersion,
        shownWidth = shownWidth, shownHeight = shownHeight, details = DetailsState.Missing, listedTags = tags,
    )
}

/** @param location the latitude and the longitude. */
private fun coordinatesOf(location: List<Double>?): Coordinates? =
    location?.takeIf { it.size == 2 }?.let { (latitude, longitude) -> Coordinates.of(latitude, longitude) }

/** Steps that a newer gallery service invented count as an edit that continues with none. */
private fun readEdit(steps: JsonElement): PhotoEdit = try {
    KNOWN_STEPS.decodeFromJsonElement(steps)
} catch (_: IllegalArgumentException) {
    NO_EDIT
}

private val KNOWN_STEPS = Json { ignoreUnknownKeys = true }

/** What a photo tells in addition in a list from several albums. */
@Serializable
private class FavoriteJson(val albumId: String, val albumTitle: String, val match: String? = null)

@Serializable
private class OverviewJson(val albums: List<OverviewAlbumJson>, val cursor: String? = null) {
    fun toStep() = OverviewStep(albums.flatMap(OverviewAlbumJson::toPhotos), cursor?.ifEmpty { null })
}

@Serializable
private class OverviewAlbumJson(val id: String, val title: String, val photos: List<OverviewPhotoJson>) {
    fun toPhotos() = photos.map { OverviewPhoto(it.id, id, title, it.date, coordinatesOf(it.location), it.editVersion) }
}

@Serializable
private class OverviewPhotoJson(val id: String, val date: String, val location: List<Double>? = null, val editVersion: Int = 0)

@Serializable
private class OpenInput(val photos: List<PhotoPlace>)

@Serializable
private class ChoicesJson(
    val tags: List<String>, val cameras: List<String>, val uploaders: List<Uploader>,
    // A gallery service that does not know people yet leaves them out.
    val people: List<AlbumPerson> = emptyList(),
    val cursor: String? = null,
) {
    fun toStep() = ChoicesStep(SearchChoices(tags, cameras, uploaders, people), cursor?.ifEmpty { null })
}

/** The answer to an upload has nothing but the id of the new photo. */
@Serializable
private class UploadedJson(val id: String)

@Serializable
private class DescribedJson(val photo: PhotoJson)

/** What a photo of the recycle bin tells in addition. */
@Serializable
private class BinnedJson(val deletedAt: String, val deletedBy: String, val expiresAt: String) {
    init {
        Instant.parse(deletedAt)
        Instant.parse(expiresAt)
    }

    fun of(photo: Photo) = BinnedPhoto(photo, deletedAt, deletedBy, expiresAt)
}

@Serializable
private class BinDeletionJson(val cleanupPending: Boolean = false, val remaining: Boolean = false)

@Serializable
private class KnownJson(val digest: String, val id: String, val name: String, val inBin: Boolean = false) {
    fun toKnown() = KnownPhoto(digest, id, name, inBin)
}

@Serializable
private class MovedJson(val id: String, val status: String, val reason: String? = null) {
    fun toOutcome(): PhotoOutcome = when (status) {
        "moved" -> PhotoOutcome.Done
        "skipped" -> PhotoOutcome.Skipped(if (reason == "gone") SkipReason.Gone else SkipReason.Forbidden)
        else -> PhotoOutcome.Failed
    }
}

@Serializable
private class PhotoDetailsJson(
    val name: String,
    val contentType: String,
    val size: Long,
    val width: Int,
    val height: Int,
    val properties: List<List<String>>,
) {
    fun toDetails() = PhotoDetails(
        name, contentType, size, width, height,
        properties.map { row ->
            require(row.size == 2)
            row[0] to row[1]
        },
    )
}

@Serializable
private class PhotoLinkJson(val url: String, val expiresOn: String) {
    fun toLink(): PhotoLink {
        val url = url.toHttpUrl()
        require(url.isHttps && url.host.endsWith(".blob.core.windows.net"))
        return PhotoLink(url, Instant.parse(expiresOn))
    }
}

@Serializable
private class ErrorJson(val error: String? = null, val code: String? = null, val movedTo: PhotoPlace? = null)

@Serializable
private class PhotosInput(val photoIds: List<String>)

@Serializable
private class MoveInput(val photoIds: List<String>, val targetAlbumId: String)

@Serializable
private class CoverInput(val photoId: String)

@Serializable
private class RoleInput(val role: Role)

@Serializable
private class DateInput(val photoIds: List<String>, val date: String)

@Serializable
private class DescriptionInput(val caption: String, val tags: List<String>, val version: Int)

@Serializable
private class EditInput(val edit: PhotoEdit?, val version: Int)

@Serializable
private class DigestsInput(val digests: List<String>)

@Serializable
private class ReactionInput(val reaction: String)

@Serializable
private class NewCommentInput(val text: String, val requestId: String)

@Serializable
private class CommentInput(val text: String)

@Serializable
private class PersonJson(val person: Person)

@Serializable
private class TagsJson(val items: List<FaceTag>, val album: AlbumJson)

@Serializable
private class PersonInput(val name: String)

@Serializable
private class MergeInput(val into: String)

@Serializable
private class TagInput(
    val name: String,
    val area: FaceArea? = null,
    val requestId: String,
    val editVersion: Int? = null,
    val join: PersonPlace? = null,
)

/** What is null is left out, and stays as it is. */
@Serializable
private class TagChangeInput(
    val name: String? = null,
    val area: FaceArea? = null,
    val editVersion: Int? = null,
    val join: PersonPlace? = null,
)

@Serializable
private class CorrectionInput(val photoIds: List<String>, val to: NewName? = null)

@Serializable
private class CorrectionsJson(val items: List<Correction>)

@Serializable
private class SwitchInput(val enabled: Boolean, val version: String? = null)

@Serializable
private class SwitchJson(val album: AlbumJson, val cleanupPending: Boolean = false)

@Serializable
private class RecognizedJson(val items: List<RecognizedPhotoJson>, val people: List<PersonName>, val next: String? = null)

@Serializable
private class RecognizedPhotoJson(val photoId: String, val editVersion: Int = 0, val faces: List<RecognizedFaceJson>) {
    fun toPhoto() = RecognizedPhoto(photoId, editVersion, faces.map(RecognizedFaceJson::toFace))
}

@Serializable
private class RecognizedFaceJson(
    val id: String, val area: FaceArea? = null, val data: String, val personId: String? = null, val rejected: List<String> = emptyList(),
) {
    fun toFace() = RecognizedFace(id, area, FaceData.decode(data), personId, rejected)
}

@Serializable
private class PendingJson(val items: List<String>, val canScan: Boolean? = null)

@Serializable
private class ScanInput(val version: String, val faces: List<ScannedJson>)

@Serializable
private class ScannedJson(val area: FaceArea, val data: String)

@Serializable
private class NamesInput(val name: String, val faces: List<FaceKey>)

@Serializable
private class RejectionsInput(val personId: String, val faces: List<FaceKey>, val albumId: String? = null)

@Serializable
private class DecisionsJson(val items: List<DecisionJson>, val person: PersonName? = null, val album: AlbumJson) {
    fun toResult(): NamingResult {
        val (skipped, done) = items.partition { it.status == "skipped" }
        return NamingResult(
            done.map(DecisionJson::key), skipped.map { SkippedFace(it.key, it.reason.orEmpty()) }, album.toAlbum(), person,
        )
    }
}

@Serializable
private class DecisionJson(val photoId: String, val id: String, val status: String, val reason: String? = null) {
    val key get() = FaceKey(photoId, id)
}

private val JSON = "application/json".toMediaType()

/** The status of the answer when an older gallery service does not know an address. It gives no reason then. */
private val GalleryException.unknownOperation: Int?
    get() = (problem as? Problem.Failed)?.takeIf { it.status in listOf(404, 405) && it.message == null }?.status

/** The gallery service changes at most this many photos at once. */
private const val MAX_DATED_PHOTOS = 50

/** The gallery service names at most this many faces at once. */
private const val MAX_CHOSEN_FACES = 50

/** The gallery service looks for at most this many files at once. */
private const val MAX_COMPARED_FILES = 200

private const val DATES_NOT_SUPPORTED = "This gallery service cannot save photo dates yet. Nothing was changed."
