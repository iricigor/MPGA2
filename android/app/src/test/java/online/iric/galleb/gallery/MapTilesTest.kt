package online.iric.galleb.gallery

import java.io.IOException
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Headers.Companion.headersOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MapTilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun `follows the rules of the map service`() = MockWebServer().use { server ->
        server.start()
        val http = mapHttpClient(folder.root)
        val tiles = MapTiles(http, "${server.url("/")}{z}/{x}/{y}.png")
        server.enqueue(MockResponse(body = "tile", headers = headersOf("Cache-Control", "max-age=600")))
        repeat(2) { assertEquals("tile", runBlocking { tiles.read(MapTile(3, 5, 2)) }.readUtf8()) }
        assertEquals(1, server.requestCount)

        val request = server.takeRequest()
        assertEquals("/3/5/2.png", request.url.encodedPath)
        assertTrue(request.headers["User-Agent"].orEmpty().startsWith("Galleb/"))
        assertNull(request.headers["Referer"])

        server.enqueue(MockResponse(code = 429))
        assertThrows(IOException::class.java) { runBlocking { tiles.read(MapTile(3, 6, 2)) } }
        http.cache?.close()
        Unit
    }
}
