package online.iric.galleb

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.flow.MutableStateFlow
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.Authentication
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SignInResult
import online.iric.galleb.gallery.GalleryLink
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okio.Buffer

/** Signs everybody in as the same user. */
class FakeSignIn(initialStatus: AuthStatus = ADA) : Authentication {
    override val status = MutableStateFlow(initialStatus)

    override suspend fun signIn(provider: Provider): SignInResult {
        status.value = ADA
        return SignInResult.Completed
    }

    override suspend fun signOut() {
        status.value = AuthStatus.SignedOut
    }

    override fun retry() = Unit

    override suspend fun token(fresh: Boolean) = "token"

    companion object {
        val ADA = AuthStatus.SignedIn(
            Account(
                "ada",
                "Ada Lovelace",
                "ada@example.com",
                imageUrl = null,
                listOf("oauth_google", "oauth_microsoft"),
                firstName = "Ada",
            ),
        )
    }
}

/**
 * Answers like the gallery API and the photo storage, for an album with [photoCount] photos.
 *
 * @param responses is null for a gallery service that does not know reactions and comments yet.
 * @param faces is null for one that does not know the people in photos yet.
 * @param edits is null for one that cannot edit photos yet.
 * @param guesses is null for one that cannot find photos by what they show.
 * @param uploads is null for one that takes no new photos.
 * @param listSize of how many photos it tells the details at once, or 0 for one without a short list of an album's photos.
 * @param captured tells when a photo was taken, like "2026-07-01 18:30". Nobody knows it for most tests.
 */
class FakeGallery(
    private val photoCount: Int = 5,
    private val role: String = "Admin",
    private val responses: FakeResponses? = null,
    private val faces: FakeFaces? = null,
    private val edits: FakeEdits? = null,
    private val guesses: FakeGuesses? = null,
    private val uploads: FakeUploads? = null,
    listSize: Int = 50,
    private val captured: (number: Int) -> String = { "" },
) : Interceptor {
    class Answer(val status: Int, val body: String)

    @Volatile
    var isOffline = false

    /** Runs before each answer, also before those of the storage. A test can let it wait or fail with an [IOException]. */
    @Volatile
    var beforeAnswer: (Interceptor.Chain) -> Unit = {}

    /** What the API answers to every request, whatever it is. */
    @Volatile
    var onlyAnswer: Answer? = null

    @Volatile
    var canViewStorage = false

    /** Whether the gallery service can search for photos. */
    @Volatile
    var hasSearch = false

    @Volatile
    var storageAnswer = Answer(200, """{"measuredAt":"2026-12-27T12:00:00Z","albums":[],
        "blobs":{"original":0,"preview":0,"thumbnail":0,"total":0},
        "unassigned":{"original":0,"preview":0,"thumbnail":0,"total":0},"tableEstimate":1024}""")

    /** Whether the storage refuses the first link to each photo, as if it had expired. */
    @Volatile
    var refusesFirstLinks = false

    /** The photo links that the storage was asked for. */
    val downloads = CopyOnWriteArrayList<HttpUrl>()

    /** Counts the links given out for each image. */
    private val links = ConcurrentHashMap<List<String>, Int>()

    val requests = CopyOnWriteArrayList<okhttp3.Request>()

    /** The IDs of the photos in the recycle bin. */
    val removedPhotos: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** The photos of the album "split" that are identical, by ID. */
    @Volatile
    var identicalPhotos = emptySet<Int>()

    /** Where photos that left the album "weekend" are now, by their old ID. Null is for an album that nobody may name. */
    @Volatile
    var movedPhotos = emptyMap<String, GalleryLink?>()

    /** Nobody was recorded for the other photos. */
    private val uploaders = mapOf(
        1 to """{"id":"u2","name":"Ana Kova","imageUrl":"","isSelf":false}""",
        2 to """{"id":"u1","name":"Ada","imageUrl":"","isSelf":true}""",
    )
    private val photoDates = ConcurrentHashMap<String, String>()
    private val albums = ConcurrentHashMap(mapOf(
        "split" to """{"id":"split","title":"Summer in Split","role":"$role","location":"Split, Croatia","date":"2026-06-14",
            "description":"Two weeks by the sea.\nBoat trips, old town and too much ice cream.",
            "photoCount":$photoCount,"coverPhotoId":"1","etag":"album1","binDays":30${if (listSize > 0) ""","photoList":$listSize""" else ""}
            ${responses?.album.orEmpty()}${faces?.album.orEmpty()}${edits?.album.orEmpty()}${guesses?.album.orEmpty()}}""",
        "weekend" to """{"id":"weekend","title":"Family weekend","role":"Reader","location":"","date":"",
            "description":"","photoCount":0,"coverPhotoId":null,"binDays":30}""",
        "club" to """{"id":"club","title":"Photo club","role":null}""",
    ))

    override fun intercept(chain: Interceptor.Chain): Response {
        if (isOffline) throw IOException("The test is offline.")
        val url = chain.request().url
        val response = Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("")
        if (url.host == STORAGE) {
            downloads += url
            beforeAnswer(chain)
            if (refusesFirstLinks && url.queryParameter("link") == "1") {
                return response.code(403).body("".toResponseBody()).build()
            }
            val (photoId, variant) = url.pathSegments
            return response.code(200).body(image(photoId.toInt(), variant).toResponseBody("image/jpeg".toMediaType())).build()
        }
        val path = url.pathSegments.drop(1)
        val isUpload = chain.request().method == "POST" && path.getOrNull(2) == "photos"
        // Otherwise every photo would stay in memory.
        requests += if (isUpload) chain.request().newBuilder().post(ByteArray(0).toRequestBody()).build() else chain.request()
        beforeAnswer(chain)
        val answer = onlyAnswer
            ?: uploads?.answer(path, chain, removedPhotos)
            ?: responses?.answer(path, chain.request())
            ?: faces?.answer(path, chain.request(), path.getOrNull(1)?.let(albums::get))
            ?: edits?.answer(path, chain.request(), path.getOrNull(1)?.let(albums::get)) { photo(it.toInt()) }
            ?: when {
                path == listOf("photo-search") && guesses != null -> guesses.find(url) { photo(it) }
                path.getOrNull(2) == "photo-search" && guesses != null ->
                    guesses.setting(chain.request()) { change -> albums.compute(path[1]) { _, album -> change(album!!) }!! }
                path == listOf("search") && hasSearch -> Answer(200, found(url))
                chain.request().method == "GET" -> answer(path, url)
                else -> mutate(path, chain.request())
            }
        return response.code(answer.status).body(answer.body.toResponseBody("application/json".toMediaType())).build()
    }

    private fun answer(path: List<String>, url: HttpUrl): Answer {
        if (path == listOf("storage")) return storageAnswer
        val album = path.getOrNull(1)
        val photo = path.getOrNull(3)
        val body = when (path.size) {
            1 -> """{"items":[${albums.values.joinToString()}],"cursor":null,"canCreate":${role != "Reader"},"canViewStorage":$canViewStorage,"search":$hasSearch}"""
            2 -> albums[album]
            3 -> when (path[2]) {
                "users" ->
                    """{"items":[{"id":"self","name":"Ada","email":"ada@example.com","role":"$role","isSelf":true,"etag":"u1"},
                        {"id":"other","name":"Other","email":"other@example.com","role":"Reader","isSelf":false,"etag":"u2"}],"cursor":null}"""

                "bin" -> {
                    val binned = removedPhotos.filter { album == "split" }.map {
                        """{"id":"$it","name":"IMG_$it.jpg","canDelete":true,"contentType":"image/jpeg","deletedBy":"Ada",
                            "deletedAt":"2100-01-01T00:00:00.000Z","expiresAt":"2100-01-31T00:00:00.000Z"}"""
                    }
                    """{"items":[${binned.joinToString()}],"cursor":null}"""
                }

                "photo-list" -> """{"items":[${photosOf(album).joinToString(transform = ::listed)}],"cursor":null}"""
                else -> {
                    val photos = photosOf(album).drop(url.queryParameter("cursor")?.toInt() ?: 0)
                    val page = photos.take(url.queryParameter("limit")?.toInt() ?: PAGE)
                    val cursor = if (page.size < photos.size) "\"${photosOf(album).size - photos.size + page.size}\"" else null
                    """{"items":[${page.joinToString { "{${photo(it)}}" }}],"cursor":$cursor}"""
                }
            }

            4 -> if (album == "weekend" && photo in movedPhotos) {
                val target = movedPhotos[photo]?.let { ""","movedTo":{"albumId":"${it.albumId}","photoId":"${it.photoId}"}""" }
                return Answer(404, """{"error":"This photo was moved.","code":"photo_moved"${target.orEmpty()}}""")
            } else {
                val number = photosOf(album).find { "$it" == photo } ?: return Answer(404, """{"error":"Photo not found."}""")
                """{${photo(number)},"size":2516582}"""
            }
            else -> link(photo!!, path[4])
        }
        return if (body == null) Answer(404, """{"error":"Album not found."}""") else Answer(200, body)
    }

    private fun link(photo: String, variant: String) =
        """{"url":"https://$STORAGE/$photo/$variant?link=${links.merge(listOf(photo, variant), 1, Int::plus)}",
            "expiresOn":"2100-01-01T00:00:00Z"}"""

    /** In the order of their upload. */
    private fun photosOf(album: String?) = if (album == "split") currentPhotos() else emptyList()

    private fun currentPhotos() =
        ((1..photoCount) + uploads?.stored.orEmpty().sorted()).filter { it.toString() !in removedPhotos }

    private fun isPortrait(number: Int) = number % 3 == 2

    private fun size(number: Int) = if (isPortrait(number)) """"width":3000,"height":4000""" else """"width":4000,"height":3000"""

    /** What the short list of the album tells about a photo, which leaves out what is empty. */
    private fun listed(number: Int): String {
        val dates = listOf("date" to photoDates["$number"].orEmpty(), "captured" to captured(number)).filter { it.second.isNotEmpty() }
        return """{"id":"$number",${dates.joinToString("") { (name, value) -> """"$name":"$value",""" }}"uploadedAt":"$UPLOADED",
            ${size(number)},"location":[43.508133,16.440193],"editVersion":${edits?.versionOf("$number") ?: 0}}"""
    }

    /** All fields of a photo. */
    private fun photo(number: Int): String {
        val taken = captured(number).let { if (it.isEmpty()) "" else """["Date taken","$it"],""" }
        return """"id":"$number","name":"IMG_$number.jpg","canDelete":${role == "Admin" || role == "Contributor" && number == 1},
            "contentType":"image/jpeg","date":"${photoDates["$number"].orEmpty()}",${size(number)},
            "properties":[$taken["Camera","Pixel 9"],["Location","43.508133, 16.440193"]],
            "digest":"${if (number in identicalPhotos) "same" else number}",
            "uploadedAt":"$UPLOADED","uploader":${uploaders[number]}${responses?.counts("$number").orEmpty()}${faces?.photo.orEmpty()}${edits?.photo("$number").orEmpty()}"""
    }

    /** Looks for a file name in the album "split", which takes two steps. */
    private fun found(url: HttpUrl): String {
        val isFirst = url.queryParameter("cursor") == null
        val half = photoCount / 2
        val progress = """"checked":${if (isFirst) half else photoCount - half},"cursor":${if (isFirst) "\"half\"" else null}"""
        if (url.queryParameter("choices") != null) return """{"tags":[],"cameras":["Pixel 9"],"uploaders":[],$progress}"""
        val photos = currentPhotos().filter { (it <= half) == isFirst && "IMG_$it.jpg".contains(url.queryParameter("q").orEmpty()) }
        return """{"items":[${photos.joinToString { """{${photo(it)},"albumId":"split","albumTitle":"Summer in Split"}""" }}],$progress}"""
    }

    private fun mutate(path: List<String>, request: okhttp3.Request): Answer {
        val albumId = path.getOrNull(1)
        val raw = request.body?.let { body -> Buffer().also(body::writeTo).readUtf8() }
        if (path.size == 2 && request.method == "PATCH") {
            val previous = Json.parseToJsonElement(albums.getValue(albumId!!)).jsonObject
            val changes = Json.parseToJsonElement(raw!!).jsonObject
            val updated = buildJsonObject { previous.forEach { (key, value) -> put(key, changes[key] ?: value) } }.toString()
            albums[albumId] = updated
            return Answer(200, updated)
        }
        if (path.getOrNull(2) == "cover") {
            val previous = Json.parseToJsonElement(albums.getValue(albumId!!)).jsonObject
            val cover = Json.parseToJsonElement(raw!!).jsonObject.getValue("photoId")
            val updated = buildJsonObject { previous.forEach { (key, value) -> put(key, if (key == "coverPhotoId") cover else value) } }.toString()
            albums[albumId] = updated
            return Answer(200, updated)
        }
        if (path.getOrNull(2) == "photo-list") {
            val asked = Json.parseToJsonElement(raw!!).jsonObject.getValue("photoIds").jsonArray.map { it.jsonPrimitive.content }
            val photos = photosOf(albumId).associateBy(Int::toString)
            val found = asked.mapNotNull(photos::get).map { """{${photo(it)},"thumbnail":${link("$it", "thumbnail")}}""" }
            return Answer(201, """{"items":[${found.joinToString()}]}""")
        }
        if (path.getOrNull(2) == "photos" && request.method == "PATCH") {
            val change = Json.parseToJsonElement(raw!!).jsonObject
            val date = change.getValue("date").jsonPrimitive.content
            change.getValue("photoIds").jsonArray.forEach { photoDates[it.jsonPrimitive.content] = date }
            return Answer(200, """{"items":[],"album":${albums[albumId]}}""")
        }
        if (path.getOrNull(2) == "photos" && request.method == "DELETE") {
            removedPhotos += path[3]
            return Answer(200, """{"cleanupPending":false,"album":${albums[albumId]}}""")
        }
        if (path.getOrNull(2) == "bin") {
            if (path.size == 3) removedPhotos.clear() else removedPhotos -= path[3]
            return Answer(200, """{"cleanupPending":false,"remaining":false,"album":${albums[albumId]}}""")
        }
        if (path.getOrNull(2) == "users" && request.method == "PATCH") {
            val selected = Json.parseToJsonElement(raw!!).jsonObject.getValue("role").jsonPrimitive.content
            return Answer(200, """{"id":"other","name":"Other","email":"other@example.com","role":"$selected","isSelf":false,"etag":"u3"}""")
        }
        return Answer(405, """{"error":"Unsupported test mutation."}""")
    }

    /** A colorful photo with its number and size, in landscape or portrait format. */
    private fun image(number: Int, variant: String): ByteArray {
        val length = when (variant) {
            "thumbnail" -> 512
            "preview", "unedited" -> 2048
            else -> 4000
        }
        val isPortrait = isPortrait(number)
        val width = if (isPortrait) length * 3 / 4 else length
        val height = if (isPortrait) length else length * 3 / 4
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val top = Color.HSVToColor(floatArrayOf(number * 67f % 360, 0.45f, 0.95f))
        val bottom = Color.HSVToColor(floatArrayOf((number * 67f + 60) % 360, 0.7f, 0.75f))
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        paint.shader = LinearGradient(0f, 0f, 0f, height.toFloat(), top, bottom, Shader.TileMode.CLAMP)
        Canvas(bitmap).apply {
            drawPaint(paint)
            paint.shader = null
            paint.color = Color.WHITE
            paint.textAlign = Paint.Align.CENTER
            paint.textSize = length / 5f
            drawText("$number", width / 2f, height / 2f, paint)
            paint.textSize = length / 20f
            drawText(variant, width / 2f, height * 0.6f, paint)
        }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()
    }

    private companion object {
        const val STORAGE = "fake.blob.core.windows.net"
        const val UPLOADED = "2026-06-20T10:00:00.000Z"

        /** The most photos that the gallery service lists at once. The app always asks for so many. */
        const val PAGE = 50
    }
}
