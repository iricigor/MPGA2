package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class ActivityApiTest {
    private val server = MockWebServer()
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    @Test
    fun `reads a page of activity and leaves out what only newer versions know`() = runBlocking {
        val ana = """{"id":"u1","name":"Ana","imageUrl":"","isSelf":false}"""
        val self = """{"id":"u2","name":"Me","imageUrl":"https://img.example.com/me","isSelf":true}"""
        reply(
            """{"items":[
                {"id":"3","type":"photos-added","at":"2026-12-20T10:00:00.000Z","actor":$ana,"count":24,"photoIds":["p","q"]},
                {"id":"2","type":"photo-praised","at":"2026-12-20T09:00:00.000Z","actor":$ana,"stars":5},
                {"id":"1","type":"member-role","at":"2026-12-20T08:00:00.000Z","actor":$ana,"person":$self,
                 "role":"Contributor","previousRole":"Curator"},
                {"id":"0","type":"member-removed","at":"2026-12-20T07:00:00.000Z","actor":$self,"person":$ana,"invited":true}
            ],"cursor":"next/1","latest":"2026-12-20T10:00:00.000Z"}""",
        )
        val other = Uploader("u1", "Ana")
        val me = Uploader("u2", "Me", "https://img.example.com/me", isSelf = true)
        val page = api.activity("a", "from/0")
        assertEquals(
            listOf(
                ActivityEntry(ActivityType.PhotosAdded, other, "2026-12-20T10:00:00.000Z", "3", count = 24, photoIds = listOf("p", "q")),
                ActivityEntry(ActivityType.MemberRole, other, "2026-12-20T08:00:00.000Z", "1", person = me, role = Role.Contributor),
                ActivityEntry(ActivityType.MemberRemoved, me, "2026-12-20T07:00:00.000Z", "0", person = other, wasInvited = true),
            ),
            page.entries,
        )
        assertEquals("next/1" to "2026-12-20T10:00:00.000Z", page.cursor to page.latest)
        val request = server.takeRequest()
        assertEquals("GET /api/albums/a/activity", "${request.method} ${request.url.encodedPath}")
        assertEquals("from/0", request.url.queryParameter("cursor"))
    }

    @Test
    fun `reads moves with and without the other album`() = runBlocking {
        val ana = """{"id":"u1","name":"Ana","imageUrl":"","isSelf":false}"""
        val at = "2026-12-20T10:00:00.000Z"
        reply(
            """{"items":[
                {"id":"2","type":"photos-moved-in","at":"$at","actor":$ana,"count":1,"photoIds":["p"],"album":{"id":"b","title":"Baltic"}},
                {"id":"1","type":"photos-moved-out","at":"$at","actor":$ana,"count":2,"photoIds":[],"album":null}
            ],"cursor":null,"latest":"$at"}""",
        )
        val other = Uploader("u1", "Ana")
        assertEquals(
            listOf(
                ActivityEntry(
                    ActivityType.PhotosMovedIn, other, at, "2", count = 1, photoIds = listOf("p"), otherAlbum = AlbumName("b", "Baltic"),
                ),
                ActivityEntry(ActivityType.PhotosMovedOut, other, at, "1", count = 2),
            ),
            api.activity("a").entries,
        )
    }

    @Test
    fun `rejects activity without a time`() {
        reply("""{"items":[{"id":"1","type":"member-joined","at":"soon","actor":{"id":"u","name":"Ana"}}],"cursor":null,"latest":""}""")
        val problem = assertThrows(GalleryException::class.java) { runBlocking { api.activity("a") } }.problem
        assertEquals(Problem.InvalidResponse, problem)
    }

    @Test
    fun `tells what the user has seen`() = runBlocking {
        reply(album(""","activityDays":90,"newActivity":false"""))
        val details = api.markActivitySeen("a", "2026-12-20T10:00:00.000Z").details!!
        assertEquals(90 to false, details.activityDays to details.newActivity)
        val request = server.takeRequest()
        assertEquals("PUT /api/albums/a/activity", "${request.method} ${request.url.encodedPath}")
        assertEquals("""{"seen":"2026-12-20T10:00:00.000Z"}""", request.body!!.utf8())
    }

    @Test
    fun `knows no activity and no invitations from an older gallery service`() = runBlocking {
        reply(album(""))
        val details = api.album("a").details!!
        assertEquals(0 to false, details.activityDays to details.newActivity)

        reply(
            """{"items":[{"id":"m","name":"Ana","email":"ana@example.com","role":"Reader","isSelf":false,"etag":"1"},
                {"id":"n","name":"Mira","email":"mira@example.com","role":"Reader","isSelf":false,"etag":"2",
                 "pending":true,"addedAt":"2026-12-20T10:00:00.000Z"}],"cursor":null}""",
        )
        assertEquals(listOf(false to "", true to "2026-12-20T10:00:00.000Z"), api.members("a").map { it.isPending to it.addedAt })
    }

    private fun album(more: String) =
        """{"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":0,"coverPhotoId":null$more}"""

    private fun reply(body: String) = server.enqueue(MockResponse(body = body))
}
