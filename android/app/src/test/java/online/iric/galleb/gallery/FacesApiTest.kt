package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class FacesApiTest {
    private val server = MockWebServer()
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }
    private val album = """"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":2"""
    private val area = FaceArea(0.1, 0.2, 0.2, 0.3)
    private val areaBody = """{"x":0.1,"y":0.2,"width":0.2,"height":0.3}"""

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    @Test
    fun `learns from the album whether its photos have people`() = runBlocking {
        reply("""{$album,"faces":{"nameLength":80}}""")
        reply("""{$album}""")
        assertEquals(FaceRules(80), api.album("a").details?.faces)
        assertEquals(null, api.album("a").details?.faces)
    }

    @Test
    fun `lists, renames, merges and deletes people`() = runBlocking {
        val person = """{"id":"n 1","name":"Nora","photoCount":2,"face":{"photoId":"p","area":$areaBody}"""
        reply("""{"items":[$person},{"id":"l","name":"Luka","photoCount":0,"face":null}]}""")
        reply("""$person,"photoIds":["p","q"]}""")
        reply("""{"person":$person,"photoIds":["p","q"]},"album":{$album}}""")
        reply("""{"person":$person,"photoIds":["p","q"]},"album":{$album}}""", 201)
        reply("""{"cleanupPending":true,"album":{$album}}""")
        val nora = Person("n 1", "Nora", 2, FacePhoto("p", area))
        val known = nora.copy(photoIds = listOf("p", "q"))
        assertEquals(listOf(nora, Person("l", "Luka", 0)), api.faces.people("a"))
        assertEquals(known, api.faces.person("a", "n 1"))
        assertEquals(known, api.faces.rename("a", "n 1", "Nora"))
        assertEquals(known, api.faces.merge("a", "l", "n 1"))
        assertEquals(true, api.faces.remove("a", "n 1").cleanupPending)
        assertEquals(
            listOf(
                "GET /api/albums/a/faces",
                "GET /api/albums/a/faces/n%201",
                """PATCH /api/albums/a/faces/n%201 {"name":"Nora"}""",
                """POST /api/albums/a/faces/l/merge {"into":"n 1"}""",
                "DELETE /api/albums/a/faces/n%201",
            ),
            requests(5),
        )
    }

    @Test
    fun `reads and changes the tags of a photo`() = runBlocking {
        val items = """"items":[{"id":"t","person":{"id":"n","name":"Nora"},"area":$areaBody},{"id":"u","person":{"id":"l","name":"Luka"},"area":null}]"""
        reply("""{$items}""")
        repeat(5) { reply("""{$items,"album":{$album,"etag":"v2"}}""", if (it < 2) 201 else 200) }
        val expected = listOf(FaceTag("t", PersonName("n", "Nora"), area), FaceTag("u", PersonName("l", "Luka")))
        assertEquals(expected, api.faces.tags("a", "p"))
        val added = api.faces.addTag("a", "p", "Luka", null, "r1")
        assertEquals(expected to "v2", added.tags to added.album.details?.etag)
        api.faces.addTag("a", "p", "Nora", area, "r2")
        api.faces.changeTag("a", "p", "t", "Ida", null)
        api.faces.changeTag("a", "p", "t", null, area)
        api.faces.removeTag("a", "p", "t")
        assertEquals(
            listOf(
                "GET /api/albums/a/face-tags/p",
                """POST /api/albums/a/face-tags/p {"name":"Luka","requestId":"r1"}""",
                """POST /api/albums/a/face-tags/p {"name":"Nora","area":$areaBody,"requestId":"r2"}""",
                """PATCH /api/albums/a/face-tags/p/t {"name":"Ida"}""",
                """PATCH /api/albums/a/face-tags/p/t {"area":$areaBody}""",
                "DELETE /api/albums/a/face-tags/p/t",
            ),
            requests(6),
        )
    }

    @Test
    fun `an area belongs to a version of the photo, and a face can be cut off`() = runBlocking {
        reply("""{"items":[{"id":"t","person":{"id":"n","name":"Nora"},"area":null,"hidden":true}]}""")
        repeat(4) { reply("""{"items":[],"album":{$album}}""") }
        reply("""{"items":[{"id":"n","name":"Nora","photoCount":2,"face":{"photoId":"p","area":$areaBody,"editVersion":3}}]}""")
        assertEquals(listOf(FaceTag("t", PersonName("n", "Nora"), hidden = true)), api.faces.tags("a", "p"))
        api.faces.addTag("a", "p", "Nora", area, "r1", editVersion = 3)
        api.faces.addTag("a", "p", "Luka", null, "r2", editVersion = 3)
        api.faces.changeTag("a", "p", "t", null, area, editVersion = 3)
        api.faces.changeTag("a", "p", "t", "Ida", null, editVersion = 3)
        assertEquals(
            listOf(
                """POST /api/albums/a/face-tags/p {"name":"Nora","area":$areaBody,"requestId":"r1","editVersion":3}""",
                """POST /api/albums/a/face-tags/p {"name":"Luka","requestId":"r2"}""",
                """PATCH /api/albums/a/face-tags/p/t {"area":$areaBody,"editVersion":3}""",
                """PATCH /api/albums/a/face-tags/p/t {"name":"Ida"}""",
            ),
            requests(5).drop(1),
        )
        assertEquals(FacePhoto("p", area, editVersion = 3), api.faces.people("a").single().face)
    }

    @Test
    fun `tells why a name was refused, and does not accept an area outside the photo`() = runBlocking {
        val message = "“Luka” is already a person in this album. Merge the two people instead."
        reply("""{"error":"$message","field":"name","code":"name_taken"}""", 409)
        reply("""{"items":[{"id":"t","person":{"id":"n","name":"Nora"},"area":{"x":2,"y":0,"width":0.1,"height":0.1}}]}""")
        assertEquals(Problem.Failed(409, message, PhotoFaces.NAME_TAKEN), problem { api.faces.rename("a", "n", "Luka") })
        assertEquals(Problem.InvalidResponse, problem { api.faces.tags("a", "p") })
    }

    @Test
    fun `connects, separates and corrects people`() = runBlocking {
        val face = """{"albumId":"b","photoId":"q","area":$areaBody}"""
        val own = """{"albumId":"a","albumTitle":"Alps","id":"n","name":"Nora","photoCount":1,"face":null,"photoIds":["p"],"mayChange":true}"""
        val other = """{"albumId":"b","albumTitle":"Rome","id":"m","name":"mum","photoCount":2,"face":{"photoId":"q","area":$areaBody},"photoIds":["q","r"],"mayChange":false}"""
        val person = """{"id":"n","name":"Nora","photoCount":1,"face":null,"photoIds":["p"],""" +
            """"connected":{"name":"mum","photoCount":3,"face":$face,"people":[$own,$other]}}"""
        reply("""{$album,"faces":{"nameLength":80,"connect":true}}""")
        reply(person)
        reply("""{"items":[{"albumId":"b","personId":"m","name":"mum","albums":["Rome","Split"],"face":null}]}""")
        reply("""{"items":[]}""")
        reply("""{"person":$person,"album":{$album}}""")
        reply("""{"person":$person,"album":{$album}}""")
        reply("""{"items":[{"photoId":"p","status":"changed"},{"photoId":"x","status":"skipped","reason":"gone"}],"album":{$album}}""")
        reply("""{"items":[],"album":{$album}}""")
        reply("""{"error":"No.","code":"connect_conflict"}""", 409)

        assertEquals(FaceRules(80, connect = true), api.album("a").details?.faces)
        val connected = Connected(
            "mum", 3, ConnectedFace("b", "q", area),
            listOf(
                ConnectedPerson("a", "Alps", "n", "Nora", 1, null, listOf("p"), mayChange = true),
                ConnectedPerson("b", "Rome", "m", "mum", 2, FacePhoto("q", area), listOf("q", "r")),
            ),
        )
        assertEquals(connected, api.faces.person("a", "n").connected)
        assertEquals(listOf(Offer("b", "m", "mum", listOf("Rome", "Split"))), api.faces.offers("a", "n"))
        api.faces.offers("a")
        assertEquals(connected, api.faces.join("a", "n", PersonPlace("b", "m")).connected)
        api.faces.separate("a", "n")
        assertEquals(
            listOf(Correction("p", "changed"), Correction("x", "skipped", Correction.GONE)),
            api.faces.correct("a", "n", listOf("p", "x"), NewName("Ida", PersonPlace("b", "i"))),
        )
        api.faces.correct("a", "n", listOf("p"), null)
        assertEquals(
            Problem.Failed(409, "No.", PhotoFaces.CONNECT_CONFLICT),
            problem { api.faces.addTag("a", "p", "mum", null, "r", join = PersonPlace("b", "m")) },
        )
        assertEquals(
            listOf(
                "GET /api/albums/a/people?person=n",
                "GET /api/albums/a/people",
                """POST /api/albums/a/faces/n/join {"albumId":"b","personId":"m"}""",
                "POST /api/albums/a/faces/n/separate {}",
                """POST /api/albums/a/faces/n/correct {"photoIds":["p","x"],"to":{"name":"Ida","join":{"albumId":"b","personId":"i"}}}""",
                """POST /api/albums/a/faces/n/correct {"photoIds":["p"]}""",
                """POST /api/albums/a/face-tags/p {"name":"mum","requestId":"r","join":{"albumId":"b","personId":"m"}}""",
            ),
            requests(9).drop(2),
        )
    }

    private fun requests(count: Int) = List(count) {
        val request = server.takeRequest()
        "${request.method} ${request.url.encodedPath}${request.url.encodedQuery?.let { "?$it" }.orEmpty()} ${request.body?.utf8().orEmpty()}".trim()
    }

    private fun problem(call: suspend () -> Unit): Problem =
        assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem

    private fun reply(body: String, status: Int = 200) =
        server.enqueue(MockResponse.Builder().code(status).body(body).build())
}
