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
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.Authentication
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SignInResult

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
            Account("ada", "Ada Lovelace", "ada@example.com", imageUrl = null, listOf("oauth_google", "oauth_microsoft")),
        )
    }
}

/** Answers like the gallery API and the photo storage, for an album with [photoCount] photos. */
class FakeGallery(private val photoCount: Int = 5) : Interceptor {
    class Answer(val status: Int, val body: String)

    @Volatile
    var isOffline = false

    /** What the API answers to every request, whatever it is. */
    @Volatile
    var onlyAnswer: Answer? = null

    @Volatile
    var canViewStorage = false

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

    private val albums = mapOf(
        "split" to """{"id":"split","title":"Summer in Split","role":"Admin","location":"Split, Croatia","date":"2026-06-14",
            "description":"Two weeks by the sea.\nBoat trips, old town and too much ice cream.",
            "photoCount":$photoCount,"coverPhotoId":"1"}""",
        "weekend" to """{"id":"weekend","title":"Family weekend","role":"Reader","location":"","date":"",
            "description":"","photoCount":0,"coverPhotoId":null}""",
        "club" to """{"id":"club","title":"Photo club","role":null}""",
    )

    override fun intercept(chain: Interceptor.Chain): Response {
        if (isOffline) throw IOException("The test is offline.")
        val url = chain.request().url
        val response = Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("")
        if (url.host == STORAGE) {
            downloads += url
            if (refusesFirstLinks && url.queryParameter("link") == "1") {
                return response.code(403).body("".toResponseBody()).build()
            }
            val (photoId, variant) = url.pathSegments
            return response.code(200).body(image(photoId.toInt(), variant).toResponseBody("image/jpeg".toMediaType())).build()
        }
        val answer = onlyAnswer ?: answer(url.pathSegments.drop(1))
        return response.code(answer.status).body(answer.body.toResponseBody("application/json".toMediaType())).build()
    }

    private fun answer(path: List<String>): Answer {
        if (path == listOf("storage")) return storageAnswer
        val album = path.getOrNull(1)
        val photo = path.getOrNull(3)
        val body = when (path.size) {
            1 -> """{"items":[${albums.values.joinToString()}],"cursor":null,"canViewStorage":$canViewStorage}"""
            2 -> albums[album]
            3 -> {
                val photos = if (album == "split") List(photoCount) { """{"id":"${it + 1}","name":"IMG_${it + 1}.jpg"}""" } else emptyList()
                """{"items":[${photos.joinToString()}],"cursor":null}"""
            }
            4 -> """{"name":"IMG_$photo.jpg","contentType":"image/jpeg","size":2516582,"width":4000,"height":3000,
                "properties":[["Camera","Pixel 9"],["GPS position","43.508133, 16.440193"]]}"""
            else -> {
                val link = links.merge(path, 1, Int::plus)
                """{"url":"https://$STORAGE/$photo/${path[4]}?link=$link","expiresOn":"2100-01-01T00:00:00Z"}"""
            }
        }
        return if (body == null) Answer(404, """{"error":"Album not found."}""") else Answer(200, body)
    }

    /** A colorful photo with its number and size, in landscape or portrait format. */
    private fun image(number: Int, variant: String): ByteArray {
        val length = when (variant) {
            "thumbnail" -> 512
            "preview" -> 2048
            else -> 4000
        }
        val isPortrait = number % 3 == 2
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
    }
}
