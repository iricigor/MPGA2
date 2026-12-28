package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoResponsesTest {
    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com", capacity = 10) { file ->
        PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
    }
    private val nora = Uploader("nora", "Nora Sample")
    private val album = runBlocking { demo.createAlbum(AlbumInput("Split", "", "", "")).id }
    private val photo = runBlocking { demo.addPhoto(album, "batch", 0, UploadFile("p.jpg", ByteArray(3))) {}.id }

    @Test
    fun `keeps one reaction of each person`() = runBlocking {
        demo.addSampleResponses("p.jpg", listOf(Reaction("❤️", nora)))
        assertEquals(Reactions(null, listOf(Reaction("❤️", nora))), demo.responses.reactions(album, photo))

        demo.responses.react(album, photo, "❤️")
        val replaced = demo.responses.react(album, photo, "🎉")
        assertEquals(Reactions("🎉", listOf(Reaction("❤️", nora), Reaction("🎉", demo.self))), replaced)
        assertEquals(2, demo.photo(album, photo).reactionCount)

        assertEquals(400, failure { demo.responses.react(album, photo, "🍕") }.status)
        assertEquals(Reactions(null, listOf(Reaction("❤️", nora))), demo.responses.react(album, photo, null))
        assertEquals(1, demo.photos(album).single().reactionCount)
    }

    @Test
    fun `adds a comment once, and loads long lists in pages`() = runBlocking {
        val first = demo.responses.addComment(album, photo, " First ", "request")
        assertEquals("First", first.text)
        assertEquals(first, demo.responses.addComment(album, photo, "First", "request"))
        repeat(24) { demo.responses.addComment(album, photo, "Comment $it", "request $it") }

        val page = demo.responses.comments(album, photo)
        val rest = demo.responses.comments(album, photo, page.cursor)
        assertEquals(null, rest.cursor)
        assertTrue(rest.items.isNotEmpty())
        assertEquals(listOf("First") + List(24) { "Comment $it" }, (page.items + rest.items).map { it.text })
        assertEquals(25, demo.photo(album, photo).commentCount)
    }

    @Test
    fun `lets people edit only their own comments, but an admin delete any`() = runBlocking {
        demo.addSampleResponses("p.jpg", emptyList(), listOf(SampleComment(nora, "Lovely", "2026-08-16T10:02:00Z")))
        val hers = demo.responses.comments(album, photo).items.single()
        val own = demo.responses.addComment(album, photo, "Yes", "request")
        assertEquals(listOf(false, true), listOf(hers, own).map { it.canEdit })
        assertEquals(403, failure { demo.responses.editComment(album, photo, hers.id, "Awful") }.status)

        assertEquals("", demo.responses.editComment(album, photo, own.id, "Yes ").editedAt)
        val edited = demo.responses.editComment(album, photo, own.id, "Yes!")
        assertEquals("Yes!", edited.text)
        assertNotEquals("", edited.editedAt)
        for (invalid in listOf(" ", "x".repeat(1001))) {
            assertEquals(400, failure { demo.responses.editComment(album, photo, own.id, invalid) }.status)
            assertEquals(400, failure { demo.responses.addComment(album, photo, invalid, "invalid") }.status)
        }

        demo.responses.deleteComment(album, photo, hers.id)
        assertEquals(listOf(edited), demo.responses.comments(album, photo).items)
        demo.responses.deleteComment(album, photo, own.id)
        assertEquals(404, failure { demo.responses.editComment(album, photo, own.id, "Late") }.status)
    }

    @Test
    fun `keeps responses in the recycle bin, but not after permanent deletion`() = runBlocking {
        demo.responses.react(album, photo, "❤️")
        val comment = demo.responses.addComment(album, photo, "Keep me", "request")
        demo.deletePhoto(album, photo)
        assertEquals(404, failure { demo.responses.reactions(album, photo) }.status)
        assertEquals(404, failure { demo.responses.comments(album, photo) }.status)
        assertEquals(404, failure { demo.responses.addComment(album, photo, "Hidden", "other") }.status)

        demo.restorePhoto(album, photo)
        assertEquals("❤️", demo.responses.reactions(album, photo).mine)
        assertEquals(listOf(comment), demo.responses.comments(album, photo).items)

        demo.deletePhoto(album, photo)
        demo.deletePermanently(album, photo)
        assertEquals(404, failure { demo.responses.comments(album, photo) }.status)
        val gone = demo.responses.counted(Photo(photo, "p.jpg"))
        assertEquals(0 to 0, gone.reactionCount to gone.commentCount)
    }

    @Test
    fun `shows what fictional people think about the sample photos`() = runBlocking {
        val sample = sampleGallery("Demo Admin", "demo.admin@example.com")
        val details = sample.albumListing().items.single { it.title == "Sample weekend" }
        assertEquals(listOf("\u2764\uFE0F", "😂", "😮", "👏", "🎉", "😢"), details.details?.responses?.reactions)
        val photos = sample.photos(details.id)
        assertTrue(photos.any { it.reactionCount == 0 && it.commentCount == 0 })
        val hills = photos.first { it.name == "Morning hills.jpg" }
        assertEquals(2 to 2, hills.reactionCount to hills.commentCount)
        val people = sample.responses.reactions(details.id, hills.id).items.map { it.person } +
            sample.responses.comments(details.id, hills.id).items.map { it.author }
        assertEquals(setOf("Nora Sample", "Luka Sample"), people.map { it?.name }.toSet())
        assertFalse(people.any { it!!.isSelf })
    }

    private fun failure(action: suspend () -> Unit) =
        assertThrows(GalleryException::class.java) { runBlocking { action() } }.problem as Problem.Failed
}