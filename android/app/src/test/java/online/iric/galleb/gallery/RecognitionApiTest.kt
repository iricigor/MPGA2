package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceModels
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.PendingScans
import online.iric.galleb.recognition.RECOGNITION_OFF
import online.iric.galleb.recognition.RecognitionRules
import online.iric.galleb.recognition.ScannedFace
import online.iric.galleb.recognition.SkippedFace
import online.iric.galleb.recognition.testData
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class RecognitionApiTest {
    private val server = MockWebServer()
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }
    private val version = FaceModels.VERSION
    private val album = """"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":2"""
    private val areaBody = """{"x":0.1,"y":0.2,"width":0.2,"height":0.3}"""
    private val area = FaceArea(0.1, 0.2, 0.2, 0.3)

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse.Builder().code(status).body(body).build())
    private fun problem(call: suspend () -> Unit) = assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem
    private fun request() = server.takeRequest().run { "$method ${url.encodedPath} ${body?.utf8().orEmpty()}".trim() }

    @Test
    fun `recognition needs a service that supports the same version`() = runBlocking {
        val rules = listOf("", ""","recognition":{"version":"$version","on":true}""", ""","recognition":{"version":"newer","on":false}""")
        rules.forEach { reply("""{$album$it}""") }
        val (older, same, newer) = List(3) { api.album("a").details?.recognition }
        assertNull(older)
        assertEquals(RecognitionRules(version, on = true), same)
        assertTrue(same!!.isSupported)
        assertFalse(newer!!.isSupported)
    }

    @Test
    fun `turns recognition on with the version of this app, and off without one`() = runBlocking {
        reply("""{"cleanupPending":false,"album":{$album,"recognition":{"version":"$version","on":true}}}""")
        reply("""{"cleanupPending":true,"album":{$album,"recognition":{"version":"$version","on":false}}}""")
        assertEquals(true, api.recognition.switch("a", true).album.details?.recognition?.on)
        assertTrue(api.recognition.switch("a", false).cleanupPending)
        assertEquals("""PUT /api/albums/a/recognition {"enabled":true,"version":"$version"}""", request())
        assertEquals("""PUT /api/albums/a/recognition {"enabled":false}""", request())
    }

    @Test
    fun `reads all faces page by page`() = runBlocking {
        val data = testData(3)
        reply(
            """{"items":[{"photoId":"p","editVersion":2,"faces":[""" +
                """{"id":"f","area":$areaBody,"data":"${data.encode()}","personId":"n","rejected":["l"]},""" +
                """{"id":"g","area":null,"data":"${data.encode()}","personId":null,"rejected":[]}]}],"people":[],"next":"p"}""",
        )
        reply("""{"items":[{"photoId":"q","editVersion":0,"faces":[]}],"people":[{"id":"n","name":"Nora"}],"next":null}""")
        val (photos, people) = api.recognition.read("a")
        assertEquals(listOf("p" to 2, "q" to 0), photos.map { it.photoId to it.editVersion })
        val (named, cutOff) = photos[0].faces
        assertEquals(listOf("f", area, "n", listOf("l")), listOf(named.id, named.area, named.personId, named.rejected))
        assertArrayEquals(data.values, named.data.values)
        assertEquals(listOf(null, null), listOf(cutOff.area, cutOff.personId))
        assertEquals(listOf(PersonName("n", "Nora")), people)
        assertEquals(listOf("", "p"), List(2) { server.takeRequest().url.queryParameter("after") })

        // An answer that never ends.
        repeat(2) { reply("""{"items":[],"people":[],"next":"p"}""") }
        assertEquals(Problem.InvalidResponse, problem { api.recognition.read("a") })
        reply("""{"error":"Off.","code":"recognition_off"}""", 409)
        assertEquals(Problem.Failed(409, "Off.", RECOGNITION_OFF), problem { api.recognition.read("a") })
    }

    @Test
    fun `stores a scan with its version`() = runBlocking {
        reply("""{"items":["p","q"],"canScan":true}""")
        reply("""{"items":[]}""")
        reply("""{"photoId":"p","editVersion":0,"faces":[]}""")
        assertEquals(PendingScans(listOf("p", "q"), canScan = true), api.recognition.pending("a"))
        assertEquals("An older service does not tell it", PendingScans(emptyList(), canScan = null), api.recognition.pending("a"))
        api.recognition.save("a", "p", listOf(ScannedFace(area, testData(1))))
        repeat(2) { assertEquals("GET /api/albums/a/recognition/pending", request()) }
        assertEquals(
            """PUT /api/albums/a/recognition/photos/p {"version":"$version","faces":[{"area":$areaBody,"data":"${testData(1).encode()}"}]}""",
            request(),
        )
    }

    @Test
    fun `names and rejects many faces in parts`() = runBlocking {
        val faces = List(60) { FaceKey("p", "f$it") }
        fun items(range: IntRange, status: String) =
            range.joinToString(",", """"items":[""", "]") { """{"photoId":"p","id":"f$it","status":"$status"}""" }
        reply("""{${items(0..49, "named")},"person":{"id":"n","name":"Nora"},"album":{$album}}""", 201)
        reply(
            """{"items":[{"photoId":"p","id":"f50","status":"skipped","reason":"taken"}],"person":null,"album":{$album}}""", 201,
        )
        val named = api.recognition.name("a", "nora", faces)
        assertEquals(faces.take(50), named.done)
        assertEquals(listOf(SkippedFace(faces[50], FaceRecognition.TAKEN)), named.skipped)
        assertEquals(PersonName("n", "Nora"), named.person)
        fun keys(part: List<FaceKey>) = part.joinToString(",", "[", "]") { """{"photoId":"p","id":"${it.id}"}""" }
        assertEquals("""POST /api/albums/a/recognition/names {"name":"nora","faces":${keys(faces.take(50))}}""", request())
        assertEquals("""POST /api/albums/a/recognition/names {"name":"nora","faces":${keys(faces.drop(50))}}""", request())

        reply("""{${items(0..0, "rejected")},"album":{$album}}""", 201)
        assertEquals(faces.take(1), api.recognition.reject("a", "n", faces.take(1)).done)
        assertEquals("""POST /api/albums/a/recognition/rejections {"personId":"n","faces":${keys(faces.take(1))}}""", request())
    }
}
