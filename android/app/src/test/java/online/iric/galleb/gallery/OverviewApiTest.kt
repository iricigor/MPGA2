package online.iric.galleb.gallery

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class OverviewApiTest {
    private val server = MockWebServer()
    private lateinit var api: GalleryApi

    @Before
    fun start() {
        server.start()
        api = GalleryApi(server.url("/"), galleryHttpClient()) { "token" }
    }

    @After
    fun stop() = server.close()

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse(code = status, body = body))

    private fun problem(action: suspend () -> Unit) =
        assertThrows(GalleryException::class.java) { runBlocking { action() } }.problem

    @Test
    fun `is only there when the gallery service tells so`() = runBlocking {
        reply("""{"items":[],"cursor":null,"overview":true}""")
        assertTrue(api.albumListing().hasOverview)
        reply("""{"items":[],"cursor":null}""")
        assertFalse(api.albumListing().hasOverview)
    }

    @Test
    fun `reads dates and places step by step`() = runBlocking {
        reply(
            """{"albums":[{"id":"a","title":"Alps","photos":[{"id":"p","date":"2020-06-15","location":[50.0875,14.4213]},
                {"id":"q","date":"2019","editVersion":2},{"id":"r","date":"2019","location":[95,1]}]}],"cursor":"next"}""",
        )
        val step = api.overview.step()
        assertEquals("next", step.cursor)
        assertEquals(
            listOf(
                OverviewPhoto("p", "a", "Alps", "2020-06-15", Coordinates(50.0875, 14.4213)),
                OverviewPhoto("q", "a", "Alps", "2019", editVersion = 2),
                OverviewPhoto("r", "a", "Alps", "2019"),
            ),
            step.photos,
        )
        // An edited photo is loaded again here too, and its picture is shared with the albums.
        assertEquals(
            listOf(Photo("p", "p.jpg", editVersion = 0), Photo("q", "q.jpg", editVersion = 2)).map { it.image("a", PhotoVariant.Thumbnail).cacheKey },
            step.photos.take(2).map { it.thumbnail.cacheKey },
        )
        val first = server.takeRequest().url
        assertEquals("/api/overview", first.encodedPath)
        assertEquals(ZoneId.systemDefault().id, first.queryParameter("zone"))
        assertNull(first.queryParameter("onThisDay"))

        reply("""{"albums":[],"cursor":null}""")
        assertNull(api.overview.step(step.cursor).cursor)
        assertEquals("next", server.takeRequest().url.queryParameter("cursor"))

        reply("""{"photos":[]}""")
        assertEquals(Problem.InvalidResponse, problem { api.overview.step() })
    }

    @Test
    fun `asks for the photos of a day until the end`() = runBlocking {
        fun photos(vararg ids: String) = """[{"id":"a","title":"Alps","photos":[${ids.joinToString { """{"id":"$it","date":"2020-06-15"}""" }}]}]"""
        reply("""{"albums":${photos("p")},"cursor":"next"}""")
        reply("""{"albums":${photos("p", "q")},"cursor":null}""")
        assertEquals(listOf("p", "q"), api.overview.onThisDay(LocalDate.parse("2026-06-15")).map { it.id })
        val (first, second) = List(2) { server.takeRequest().url }
        assertEquals("2026-06-15" to null, first.queryParameter("onThisDay") to first.queryParameter("zone"))
        assertEquals("2026-06-15" to "next", second.queryParameter("onThisDay") to second.queryParameter("cursor"))

        repeat(2) { reply("""{"albums":[],"cursor":"same"}""") }
        assertEquals(Problem.InvalidResponse, problem { api.overview.onThisDay(LocalDate.parse("2026-06-15")) })
    }

    @Test
    fun `opens photos of several albums at once`() = runBlocking {
        reply(
            """{"items":[{"id":"p","name":"Lake.jpg","albumId":"a","albumTitle":"Alps",
                "properties":[["Location","50.08750, 14.42130"]]}],"cursor":null}""",
            status = 201,
        )
        val opened = api.overview.open(listOf(OverviewPhoto("p", "a", "Alps", "2020"), OverviewPhoto("q", "b", "Bay", "2020"))).single()
        assertEquals(Triple("p", "a", "Alps"), Triple(opened.photo.id, opened.albumId, opened.albumTitle))
        assertEquals(Coordinates(50.0875, 14.4213), opened.photo.location)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("""{"photos":[{"albumId":"a","photoId":"p"},{"albumId":"b","photoId":"q"}]}""", request.body!!.utf8())
    }
}
