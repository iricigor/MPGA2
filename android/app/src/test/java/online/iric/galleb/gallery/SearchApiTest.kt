package online.iric.galleb.gallery

import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class SearchApiTest {
    private val server = MockWebServer()
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse(code = status, body = body))

    /** The parameters of the next request. */
    private fun asked() = server.takeRequest().url.let { url ->
        assertEquals("/api/search", url.encodedPath)
        url.queryParameterNames.associateWith { url.queryParameter(it) }
    }

    @Test
    fun `asks for photos step by step with the filters in use`() = runBlocking {
        reply("""{"items":[{"id":"p","name":"p.jpg","albumId":"a","albumTitle":"Alps"}],"checked":1900,"cursor":"next"}""")
        reply("""{"items":[],"checked":12,"cursor":null}""")
        val query = SearchQuery(
            "Šarac & lake", "a", "2026-01-01", "2026-12-31", "u1", "p1", "Sea", "X 1", hasLocation = true, isFavorite = true,
        )
        val step = api.searchPhotos(query)
        assertEquals(listOf(Favorite(Photo("p", "p.jpg"), "a", "Alps")), step.photos)
        assertEquals(1900 to "next", step.checked to step.cursor)
        val sent = mapOf(
            "zone" to ZoneId.systemDefault().id, "q" to "Šarac & lake", "album" to "a", "from" to "2026-01-01", "to" to "2026-12-31",
            "uploader" to "u1", "person" to "p1", "tag" to "Sea", "camera" to "X 1", "location" to "1", "favorite" to "1",
        )
        assertEquals(sent, asked())

        assertEquals(12 to null, api.searchPhotos(query, "next").let { it.checked to it.cursor })
        assertEquals(sent + ("cursor" to "next"), asked())

        reply("""{"items":[],"checked":0,"cursor":null}""")
        api.searchPhotos(SearchQuery("lake"))
        assertEquals(setOf("zone", "q"), asked().keys)
    }

    @Test
    fun `asks for the choices of one album or of all`() = runBlocking {
        val body = """{"tags":["Sea"],"cameras":["X 1"],"uploaders":[{"id":"u1","name":"Ana","imageUrl":"","isSelf":true}],"checked":5,"cursor":"next"}"""
        reply(body)
        reply(body.replace(
            "\"checked\"",
            "\"people\":[{\"id\":\"shared\",\"name\":\"Ida\",\"albumId\":\"a\",\"groupId\":\"group\",\"people\":" +
                "[{\"id\":\"p1\",\"name\":\"Ida\",\"albumId\":\"a\",\"photoCount\":2}," +
                "{\"id\":\"p2\",\"name\":\"Mum\",\"albumId\":\"b\",\"photoCount\":1}]}],\"checked\"",
        ))
        val step = api.searchChoices("")
        assertEquals(SearchChoices(listOf("Sea"), listOf("X 1"), listOf(Uploader("u1", "Ana", isSelf = true))), step.choices)
        assertEquals("next", step.cursor)
        assertEquals(mapOf("choices" to "1"), asked())
        assertEquals(
            listOf(AlbumPerson(
                "shared", "Ida", "a",
                listOf(AlbumPersonPart("p1", "Ida", "a", 2), AlbumPersonPart("p2", "Mum", "b", 1)), "group",
            )),
            api.searchChoices("a", "next").choices.people,
        )
        assertEquals(mapOf("choices" to "1", "album" to "a", "cursor" to "next"), asked())
    }

    @Test
    fun `reports refusals and answers that are no results`() {
        fun problem() = assertThrows(GalleryException::class.java) { runBlocking { api.searchPhotos(SearchQuery("lake")) } }.problem
        reply("""{"error":"The search changed. Start it again."}""", 400)
        assertEquals(Problem.Failed(400, "The search changed. Start it again."), problem())
        reply("""{"items":[],"cursor":null}""")
        assertEquals(Problem.InvalidResponse, problem())
    }
}
