package online.iric.galleb

import android.os.SystemClock
import java.io.IOException
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Request
import okio.Buffer
import okio.HashingSink
import okio.blackholeSink
import okio.buffer

/**
 * Answers like the gallery API about photos that are added to the album "split". They have to be called IMG_6.jpg and so on,
 * because [FakeGallery] knows its photos only by their numbers.
 *
 * @param server answers instead, if there is one.
 */
class FakeUploads(private val server: HttpUrl? = null) {
    /** The numbers of the photos that arrived. */
    val stored: MutableSet<Int> = ConcurrentHashMap.newKeySet()

    /** After how many milliseconds an upload is answered, which also applies to those that wait already. */
    @Volatile
    var delay = 0L

    /** Whether every request about these photos fails for lack of a connection, which also ends those that wait already. */
    @Volatile
    var isOffline = false

    /** The names of the photos that are refused, as if the server had too much to do. */
    @Volatile
    var refused = emptySet<String>()

    /** The most photos that were on their way at the same time, and the most HEIC photos. */
    @Volatile
    var most = 0
        private set

    @Volatile
    var mostHeic = 0
        private set

    private val underWay = mutableListOf<String>()
    private val digests = ConcurrentHashMap<String, Int>()
    private val checked: MutableSet<String> = ConcurrentHashMap.newKeySet()

    fun countUnderWay() = synchronized(underWay) { underWay.size }

    /**
     * Is null for a request that is about something else.
     *
     * @param binned the IDs of the photos in the recycle bin.
     */
    fun answer(path: List<String>, chain: Interceptor.Chain, binned: Set<String>): FakeGallery.Answer? = when {
        chain.request().method != "POST" || path.size != 3 -> null
        path[2] == "duplicates" -> server?.let { pass(chain, it) } ?: find(chain.request(), binned)
        path[2] == "photos" -> upload(chain)
        else -> null
    }

    private fun pass(chain: Interceptor.Chain, server: HttpUrl): FakeGallery.Answer {
        val url = chain.request().url.newBuilder().scheme(server.scheme).host(server.host).port(server.port).build()
        return chain.proceed(chain.request().newBuilder().url(url).build()).use { FakeGallery.Answer(it.code, it.body.string()) }
    }

    private fun ensureOnline() {
        if (isOffline) throw IOException("The phone has no connection.")
    }

    private fun find(request: Request, binned: Set<String>): FakeGallery.Answer {
        ensureOnline()
        val question = Json.parseToJsonElement(Buffer().also(request.body!!::writeTo).readUtf8()).jsonObject
        val asked = question.getValue("digests").jsonArray.map { it.jsonPrimitive.content }
        checked += asked
        val found = asked.mapNotNull { digest ->
            digests[digest]?.let { """{"digest":"$digest","id":"$it","name":"IMG_$it.jpg","inBin":${"$it" in binned}}""" }
        }
        return FakeGallery.Answer(200, """{"items":[${found.joinToString()}],"cursor":null}""")
    }

    private fun upload(chain: Interceptor.Chain): FakeGallery.Answer {
        val name = URLDecoder.decode(chain.request().header("X-Photo-Name")!!, "UTF-8")
        synchronized(underWay) {
            underWay += name
            most = maxOf(most, underWay.size)
            mostHeic = maxOf(mostHeic, underWay.count { it.endsWith(".heic") })
        }
        try {
            val number = name.filter(Char::isDigit).toInt()
            val answer = server?.let { pass(chain, it) } ?: receive(chain, name, number)
            if (answer.status < 300) stored += number
            return answer
        } finally {
            synchronized(underWay) { underWay -= name }
        }
    }

    private fun receive(chain: Interceptor.Chain, name: String, number: Int): FakeGallery.Answer {
        val hash = HashingSink.sha256(blackholeSink())
        hash.buffer().use(chain.request().body!!::writeTo)
        val digest = hash.hash.hex()
        val start = SystemClock.elapsedRealtime()
        ensureOnline()
        while (SystemClock.elapsedRealtime() - start < delay) {
            if (chain.call().isCanceled()) throw IOException("The app no longer waits for an answer.")
            Thread.sleep(10)
            ensureOnline()
        }
        if (name in refused) return FakeGallery.Answer(503, """{"error":"The test refuses this photo."}""")
        if (digest !in checked) return FakeGallery.Answer(400, """{"error":"Nobody asked whether this photo is a duplicate."}""")
        digests[digest] = number
        return FakeGallery.Answer(201, """{"id":"$number"}""")
    }
}
