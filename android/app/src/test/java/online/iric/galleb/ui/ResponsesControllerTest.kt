package online.iric.galleb.ui

import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.CommentPage
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoComment
import online.iric.galleb.gallery.PhotoResponses
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Reaction
import online.iric.galleb.gallery.Reactions
import online.iric.galleb.gallery.Uploader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ResponsesControllerTest {
    private val nora = Uploader("nora", "Nora")
    private val self = Uploader("self", "Ana", isSelf = true)
    private val api = FakeResponses()

    @Test
    fun `shows a reaction at once, and takes back a refused one`() = runTest {
        var count = -1
        var isByUser = true
        val reactions = ReactionsController(this, api, "a", "p") { items, isNew ->
            count = items
            isByUser = isNew
        }
        api.reactions = Reactions(null, listOf(Reaction("❤️", nora)))
        reactions.choose("🎉")
        assertNull(reactions.reactions)
        reactions.load()
        advanceUntilIdle()
        assertEquals(1, count)
        assertFalse(isByUser)

        reactions.choose("🎉")
        assertEquals("🎉", reactions.reactions?.mine)
        assertEquals(listOf("❤️", "🎉"), reactions.reactions?.items?.map { it.reaction })
        // A second choice waits for the first one.
        reactions.choose("❤️")
        advanceUntilIdle()
        assertEquals(listOf<String?>("🎉"), api.choices)
        assertEquals(2, count)
        assertTrue(isByUser)

        api.problem = Problem.Offline
        reactions.choose("❤️")
        assertEquals("❤️", reactions.reactions?.mine)
        advanceUntilIdle()
        assertEquals("🎉", reactions.reactions?.mine)
        assertEquals(Problem.Offline, reactions.problem)
        assertTrue(reactions.isRefused)

        api.problem = null
        reactions.choose("🎉")
        advanceUntilIdle()
        assertEquals(Reactions(null, listOf(Reaction("❤️", nora))), reactions.reactions)
        assertNull(reactions.problem)
        assertEquals(1, count)
    }

    @Test
    fun `sends a comment again without adding it twice`() = runTest {
        var count = 0
        val comments = CommentsController(this, api, "a", "p") { change, _ -> count = change(count) }
        comments.load()
        advanceUntilIdle()
        comments.draft = "  "
        comments.post(limit = 10)
        assertEquals(Refusal.Empty(null), comments.refusal)
        comments.draft = "x".repeat(11)
        comments.post(limit = 10)
        assertEquals(Refusal.TooLong(null), comments.refusal)
        assertTrue(api.requests.isEmpty())

        comments.draft = " Hello "
        api.losesAnswer = true
        comments.post(limit = 10)
        assertTrue(comments.isSaving)
        advanceUntilIdle()
        assertEquals(Refusal.Failed(null, Problem.Offline), comments.refusal)
        assertEquals(" Hello ", comments.draft)

        comments.post(limit = 10)
        advanceUntilIdle()
        assertEquals("", comments.draft)
        assertEquals(CommentNotice.Posted, comments.notice)
        assertEquals(listOf("Hello"), comments.items?.map { it.text })
        assertEquals(1, count)
        assertEquals(1, api.requests.distinct().size)

        comments.draft = "Hello"
        comments.post(limit = 10)
        advanceUntilIdle()
        assertEquals(2, comments.items?.size)
        assertNotEquals(api.requests.first(), api.requests.last())
    }

    @Test
    fun `keeps a new comment below the older ones that are still to be loaded`() = runTest {
        var count = 5
        val comments = CommentsController(this, api, "a", "p") { change, _ -> count = change(count) }
        repeat(5) { api.add("Comment $it", nora) }
        comments.load()
        advanceUntilIdle()
        assertEquals(listOf("Comment 0", "Comment 1"), comments.items?.map { it.text })
        assertEquals(5, count)

        comments.draft = "Mine"
        comments.post(limit = 100)
        advanceUntilIdle()
        assertEquals(2, comments.items?.size)
        assertEquals(listOf("Mine"), comments.added.map { it.text })
        assertEquals(6, count)

        comments.loadMore()
        advanceUntilIdle()
        assertTrue(comments.hasMore)
        api.problem = Problem.Offline
        comments.loadMore()
        advanceUntilIdle()
        assertEquals(Problem.Offline, comments.problem)
        assertEquals(4, comments.items?.size)
        api.problem = null
        comments.retry()
        advanceUntilIdle()
        assertFalse(comments.hasMore)
        assertEquals(List(5) { "Comment $it" } + "Mine", comments.items?.map { it.text })
        assertTrue(comments.added.isEmpty())
    }

    @Test
    fun `keeps what the user writes when a change fails or the list loads again`() = runTest {
        var count = 0
        val comments = CommentsController(this, api, "a", "p") { change, _ -> count = change(count) }
        val own = api.add("Old", self)
        comments.load()
        advanceUntilIdle()
        assertEquals(1, count)

        comments.edit(own)
        comments.changeEdit(own.id, "New")
        comments.draft = "Later"
        api.problem = Problem.Failed(503, null)
        comments.saveEdit(own.id, limit = 10)
        advanceUntilIdle()
        assertEquals(Refusal.Failed(own.id, Problem.Failed(503, null)), comments.refusal)
        api.problem = null
        comments.load()
        advanceUntilIdle()
        assertNull(comments.refusal)
        assertEquals("New", comments.edits[own.id])
        assertEquals("Later", comments.draft)

        comments.saveEdit(own.id, limit = 10)
        advanceUntilIdle()
        assertEquals(CommentNotice.Saved(own.id), comments.notice)
        assertEquals("New", comments.items?.single()?.text)
        assertTrue(comments.edits.isEmpty())

        var isClosed = false
        comments.delete(own.id) { isClosed = true }
        assertFalse(isClosed)
        advanceUntilIdle()
        assertTrue(isClosed)
        assertEquals(emptyList<PhotoComment>(), comments.items)
        assertEquals(0, count)
    }

    @Test
    fun `tells whether the user has changed the number of comments`() = runTest {
        val byUser = mutableListOf<Boolean>()
        val comments = CommentsController(this, api, "a", "p") { _, isByUser -> byUser += isByUser }
        comments.load()
        advanceUntilIdle()
        assertEquals(listOf(false), byUser)
        comments.draft = "Mine"
        comments.post(limit = 10)
        advanceUntilIdle()
        assertEquals(listOf(false, true), byUser)
        comments.delete(comments.items!!.single().id)
        advanceUntilIdle()
        assertEquals(listOf(false, true, true), byUser)
    }

    @Test
    fun `reads again what was loading during a change`() = runTest {
        val comments = CommentsController(this, api, "a", "p") { _, _ -> }
        api.add("Old", nora)
        comments.load()
        runCurrent()
        comments.draft = "Mine"
        comments.post(limit = 10)
        advanceUntilIdle()
        assertEquals(listOf("Old", "Mine"), comments.items?.map { it.text })
        assertTrue(comments.added.isEmpty())
    }

    /** Answers a second after it was asked, in pages of two. */
    private inner class FakeResponses : PhotoResponses {
        var problem: Problem? = null
        var losesAnswer = false
        var reactions = Reactions()
        val choices = mutableListOf<String?>()
        val requests = mutableListOf<String>()
        private var stored = emptyList<PhotoComment>()
        private val known = mutableMapOf<String, PhotoComment>()
        private var written = 0

        fun add(text: String, author: Uploader): PhotoComment {
            val isOwn = author.isSelf
            val id = (++written).toString().padStart(3, '0')
            return PhotoComment(id, text, "2026-08-16T10:02:00Z", author = author, canEdit = isOwn, canDelete = isOwn)
                .also { stored += it }
        }

        override suspend fun reactions(albumId: String, photoId: String): Reactions = answer { reactions }

        override suspend fun react(albumId: String, photoId: String, reaction: String?) = answer {
            choices += reaction
            val others = reactions.items.filter { it.person != self }
            reactions = Reactions(reaction, others + listOfNotNull(reaction).map { Reaction(it, self) })
            reactions
        }

        override suspend fun comments(albumId: String, photoId: String, cursor: String?): CommentPage {
            val items = stored.filter { it.id > cursor.orEmpty() }
            return answer { CommentPage(items.take(2), if (items.size > 2) items[1].id else null) }
        }

        override suspend fun addComment(albumId: String, photoId: String, text: String, requestId: String) = answer {
            requests += requestId
            val comment = known.getOrPut(requestId) { add(text, self) }
            if (losesAnswer) {
                losesAnswer = false
                throw GalleryException(Problem.Offline)
            }
            comment
        }

        override suspend fun editComment(albumId: String, photoId: String, commentId: String, text: String) = answer {
            val edited = stored.first { it.id == commentId }.copy(text = text, editedAt = "2026-08-16T11:00:00Z")
            stored = stored.map { if (it.id == commentId) edited else it }
            edited
        }

        override suspend fun deleteComment(albumId: String, photoId: String, commentId: String) = answer {
            stored = stored.filter { it.id != commentId }
        }

        private suspend fun <T> answer(result: () -> T): T {
            delay(1.seconds)
            problem?.let { throw GalleryException(it) }
            return result()
        }
    }
}