package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class ResponsesApiTest {
    private val server = MockWebServer()
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { "token" } }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    @Test
    fun `learns from the album whether members can respond, and counts responses`() = runBlocking {
        val album = """"id":"a","title":"Alps","role":"Reader","description":"","location":"","date":"","photoCount":2"""
        reply("""{$album,"responses":{"reactions":["❤️","🎉"],"commentLength":1000}}""")
        reply("""{$album}""")
        assertEquals(ResponseRules(listOf("❤️", "🎉"), 1000), api.album("a").details?.responses)
        assertEquals(null, api.album("a").details?.responses)

        reply("""{"items":[{"id":"p","name":"p.jpg","reactionCount":2,"commentCount":1},{"id":"q","name":"q.jpg"}],"cursor":null}""")
        assertEquals(listOf(2 to 1, 0 to 0), api.photos("a").map { it.reactionCount to it.commentCount })
    }

    @Test
    fun `sets and removes the reaction of the user`() = runBlocking {
        val person = """{"id":"u","name":"Ana","imageUrl":"","isSelf":true}"""
        repeat(2) { reply("""{"mine":"❤️","items":[{"reaction":"🎉","person":null},{"reaction":"❤️","person":$person}]}""") }
        reply("""{"mine":null,"items":[]}""")
        val expected = Reactions("❤️", listOf(Reaction("🎉"), Reaction("❤️", Uploader("u", "Ana", "", isSelf = true))))
        assertEquals(expected, api.responses.reactions("a", "p"))
        assertEquals(expected, api.responses.react("a", "p", "❤️"))
        assertEquals(Reactions(), api.responses.react("a", "p", null))

        val requests = List(3) { server.takeRequest() }
        assertEquals(List(3) { "/api/albums/a/reactions/p" }, requests.map { it.url.encodedPath })
        assertEquals(listOf("GET", "PUT", "DELETE"), requests.map { it.method })
        assertEquals("""{"reaction":"❤️"}""", requests[1].body!!.utf8())
    }

    @Test
    fun `reads, writes, edits and deletes comments`() = runBlocking {
        val body = """{"id":"1-x","text":"<b>Hi</b>","createdAt":"2026-12-28T10:00:00.000Z","editedAt":"","author":null,
            "canEdit":true,"canDelete":true}"""
        val comment = PhotoComment("1-x", "<b>Hi</b>", "2026-12-28T10:00:00.000Z", canEdit = true, canDelete = true)
        reply("""{"items":[$body],"cursor":"next/1"}""")
        reply("""{"items":[],"cursor":null}""")
        reply(body, 201)
        reply(body.replace("\"editedAt\":\"\"", "\"editedAt\":\"2026-12-28T11:00:00.000Z\""))
        reply("", 204)

        assertEquals(CommentPage(listOf(comment), "next/1"), api.responses.comments("a", "p"))
        assertEquals(CommentPage(emptyList()), api.responses.comments("a", "p", "next/1"))
        assertEquals(comment, api.responses.addComment("a", "p", "<b>Hi</b>", "request"))
        assertEquals("2026-12-28T11:00:00.000Z", api.responses.editComment("a", "p", "1-x", "Hi").editedAt)
        api.responses.deleteComment("a", "p", "1-x")

        val requests = List(5) { server.takeRequest() }
        assertEquals("next/1", requests[1].url.queryParameter("cursor"))
        assertEquals(
            listOf("POST /api/albums/a/comments/p", "PATCH /api/albums/a/comments/p/1-x", "DELETE /api/albums/a/comments/p/1-x"),
            requests.drop(2).map { "${it.method} ${it.url.encodedPath}" },
        )
        assertEquals("""{"text":"<b>Hi</b>","requestId":"request"}""", requests[2].body!!.utf8())
        assertEquals("""{"text":"Hi"}""", requests[3].body!!.utf8())
    }

    @Test
    fun `tells why a change was refused`() {
        reply("""{"error":"You can edit only your own comments."}""", 403)
        assertEquals(
            Problem.Failed(403, "You can edit only your own comments."),
            problem { api.responses.editComment("a", "p", "1-x", "Hi") },
        )
        reply("""{"items":[{"id":"1-x","text":"Hi","createdAt":"yesterday"}],"cursor":null}""")
        assertEquals(Problem.InvalidResponse, problem { api.responses.comments("a", "p") })
    }

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse(status, body = body))

    private fun problem(call: suspend () -> Unit): Problem =
        assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem
}