package online.iric.galleb.gallery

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

class PhotoGuessesApiTest {
    private val server = MockWebServer()
    private val album = """"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":2"""
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse(code = status, body = body))

    private fun request() = server.takeRequest().let { "${it.method} ${it.url.encodedPath} ${it.body?.utf8().orEmpty()}".trim() }

    private fun parameters() = server.takeRequest().url.let { url ->
        assertEquals("/api/photo-search", url.encodedPath)
        url.queryParameterNames.associateWith { url.queryParameter(it) }
    }

    @Test
    fun `asks for guesses step by step and keeps their order`() = runBlocking {
        reply(
            """{"items":[{"id":"z","name":"z.jpg","takenAt":"2020-01-01T00:00:00","albumId":"a","albumTitle":"Alps"},""" +
                """{"id":"b","name":"b.jpg","takenAt":"2026-01-01T00:00:00","albumId":"c","albumTitle":"Club"}],"waiting":3,"cursor":"next"}""",
        )
        reply("""{"items":[],"waiting":0,"cursor":null,"understood":"(child or dog), without cat"}""")
        val text = "(child OR dog) AND !cat & čaj"
        val step = api.guesses.find(text)
        assertEquals(listOf("z" to "a", "b" to "c"), step.photos.map { it.photo.id to it.albumId })
        assertEquals(3 to "next", step.waiting to step.cursor)
        assertNull(step.understood)
        assertEquals(mapOf("q" to text), parameters())

        val last = api.guesses.find(text, cursor = "next")
        assertEquals(0 to null, last.waiting to last.cursor)
        assertEquals("(child or dog), without cat", last.understood)
        assertEquals(mapOf("q" to text, "cursor" to "next"), parameters())
    }

    @Test
    fun `reads how well photos match, also from older and newer gallery services`() = runBlocking {
        fun photo(id: String, match: String = "") = """{"id":"$id","name":"$id.jpg","albumId":"a","albumTitle":"Alps"$match}"""
        val photos = listOf(
            photo("s", ""","match":"strong""""), photo("p", ""","match":"possible""""), photo("w", ""","match":"weak""""),
            photo("new", ""","match":"perfect""""), photo("old"),
        )
        reply("""{"items":[${photos.joinToString()}],"waiting":0,"cursor":"next","nextMatch":"weak"}""")
        reply("""{"items":[],"waiting":0,"cursor":null,"nextMatch":null}""")
        val step = api.guesses.find("boat")
        assertEquals(listOf(MatchStrength.Strong, MatchStrength.Possible, MatchStrength.Weak, null, null), step.photos.map { it.match })
        assertEquals(MatchStrength.Weak, step.nextMatch)
        assertNull(api.guesses.find("boat", cursor = "next").nextMatch)
    }

    @Test
    fun `asks for guesses from one album`() = runBlocking {
        repeat(2) { reply("""{"items":[],"waiting":0,"cursor":null}""") }
        api.guesses.find("boat", "a")
        api.guesses.find("boat", "a", "next")
        assertEquals(mapOf("q" to "boat", "album" to "a"), parameters())
        assertEquals(mapOf("q" to "boat", "album" to "a", "cursor" to "next"), parameters())
    }

    @Test
    fun `tells why there are no guesses`() {
        reply("""{"error":"Say what to look for as well.","field":"q","code":"unclear_search"}""", 400)
        reply("""{"items":[]}""")
        fun problem() = assertThrows(GalleryException::class.java) { runBlocking { api.guesses.find("!cat") } }.problem
        assertEquals(Problem.Failed(400, "Say what to look for as well.", UNCLEAR_SEARCH), problem())
        assertEquals(Problem.InvalidResponse, problem())
    }

    @Test
    fun `switches photo search and reads its progress`() = runBlocking {
        reply("""{"cleanupPending":false,"album":{$album,"photoSearch":{"on":true}}}""")
        reply("""{"cleanupPending":true,"album":{$album,"photoSearch":{"on":false}}}""")
        reply("""{"total":10,"done":6,"failed":1}""")
        assertEquals(true, api.guesses.switch("a", true).album.details?.photoSearch?.on)
        api.guesses.switch("a", false).let {
            assertTrue(it.cleanupPending)
            assertFalse(it.album.details!!.photoSearch!!.on)
        }
        assertEquals(3, api.guesses.progress("a").waiting)
        assertEquals("""PUT /api/albums/a/photo-search {"enabled":true}""", request())
        assertEquals("""PUT /api/albums/a/photo-search {"enabled":false}""", request())
        assertEquals("GET /api/albums/a/photo-search", request())
    }

    @Test
    fun `knows no photo search when the gallery service does not mention it`() = runBlocking {
        reply("""{"items":[{$album}]}""")
        assertNull(api.albums().single().details!!.photoSearch)
    }
}
