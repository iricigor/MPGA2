package online.iric.galleb.updates

import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class UpdateClientTest {
    private val server = MockWebServer()
    private val bytes = "APK download bytes".toByteArray()
    private val release = UpdateRelease(
        12, "1.2.3",
        "https://github.com/iricigor/MPGA2/releases/download/android-v1.2.3-12/galleb-release.apk",
        bytes.size.toLong(), MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) },
    )
    private val client by lazy {
        UpdateClient(updateHttpClient().newBuilder().addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().url(server.url(chain.request().url.encodedPath)).build())
        }.build())
    }

    @get:Rule val folder = TemporaryFolder()

    @Before fun start() = server.start()
    @After fun stop() = server.close()

    @Test
    fun `reads a public release and distinguishes no publication from service errors`() = runBlocking {
        server.enqueue(MockResponse(200, body = Json.encodeToString(release)))
        assertEquals(release, client.latest())
        val request = server.takeRequest()
        assertEquals("/iricigor/MPGA2/releases/latest/download/galleb-update.json", request.url.encodedPath)
        assertNull(request.headers["Authorization"])
        server.enqueue(MockResponse(404))
        assertNull(client.latest())
        server.enqueue(MockResponse(503))
        assertEquals(UpdateProblem.Network, problem { client.latest() })
    }

    @Test
    fun `rejects invalid oversized and foreign release metadata`() {
        val invalid = listOf(
            "not JSON", "{}", "x".repeat(16 * 1024 + 1),
            Json.encodeToString(release.copy(versionCode = 1)),
            Json.encodeToString(release.copy(versionName = "1.2.3-beta")),
            Json.encodeToString(release.copy(size = 0)),
            Json.encodeToString(release.copy(size = 256L * 1024 * 1024 + 1)),
            Json.encodeToString(release.copy(sha256 = "not-a-digest")),
            Json.encodeToString(release.copy(downloadUrl = release.downloadUrl.replace("https:", "http:"))),
            Json.encodeToString(release.copy(downloadUrl = release.downloadUrl.replace("MPGA2/", "other/"))),
            Json.encodeToString(release.copy(downloadUrl = release.downloadUrl + "?redirect=elsewhere")),
        )
        for (body in invalid) {
            server.enqueue(MockResponse(200, body = body))
            assertEquals(UpdateProblem.InvalidRelease, problem { client.latest() })
        }
    }

    @Test
    fun `downloads bytes with progress and checks their size and digest`() = runBlocking {
        server.enqueue(MockResponse(200, body = bytes.decodeToString()))
        val file = folder.newFile()
        val progress = mutableListOf<Long>()
        client.download(release, file, progress::add)
        assertArrayEquals(bytes, file.readBytes())
        assertEquals(bytes.size.toLong(), progress.last())
        assertNull(server.takeRequest().headers["Authorization"])
        server.enqueue(MockResponse(200, body = bytes.decodeToString().uppercase()))
        assertEquals(UpdateProblem.InvalidApk, problem { client.download(release, file) {} })
        assertFalse(file.exists())
        server.enqueue(MockResponse(200, body = "short"))
        assertEquals(UpdateProblem.InvalidApk, problem { client.download(release, file) {} })
        server.enqueue(MockResponse(404))
        assertEquals(UpdateProblem.Network, problem { client.download(release, file) {} })
    }

    @Test
    fun `checks streamed size without trusting the content length and reports storage failures`() {
        val file = folder.newFile()
        for (body in listOf("short", bytes.decodeToString() + "extra")) {
            server.enqueue(MockResponse.Builder().chunkedBody(body, 3).build())
            assertEquals(UpdateProblem.InvalidApk, problem { client.download(release, file) {} })
            assertFalse(file.exists())
        }
        server.enqueue(MockResponse(200, body = bytes.decodeToString()))
        assertEquals(UpdateProblem.Storage, problem { client.download(release, File(folder.root, "missing/update.apk")) {} })
    }

    private fun problem(block: suspend () -> Any?): UpdateProblem =
        assertThrows(UpdateException::class.java) { runBlocking { block(); Unit } }.problem
}
