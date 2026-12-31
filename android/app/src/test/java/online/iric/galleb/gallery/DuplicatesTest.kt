package online.iric.galleb.gallery

import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DuplicatesTest {
    @Test
    fun `the digest is the same as on the web and the server`() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256("abc".toByteArray()))
    }

    @Test
    fun `identical photos form groups that always keep one sensible copy`() {
        fun photo(id: String, digest: String = "", date: String = "", canDelete: Boolean = true) =
            Photo(id, id, canDelete, date = date, digest = digest)
        val photos = listOf(photo("1", "a"), photo("2", "b"), photo("3", "a"), photo("4"), photo("5"), photo("6", "a", "2001"))
        val group = duplicateGroups(photos).single()
        assertEquals(listOf("1", "3", "6"), group.map { it.id })
        assertEquals("A corrected date would be lost", "6", copyToKeep(group, emptySet(), null).id)
        assertEquals("3", copyToKeep(group, emptySet(), "3").id)
        assertEquals("1", copyToKeep(group, setOf("1"), "3").id)
        assertEquals(listOf("3", "6"), extraCopies(group, setOf("1"), "3").map { it.id })

        val mixed = listOf(photo("1", "a"), photo("2", "a", canDelete = false), photo("3", "a", canDelete = false))
        assertEquals("2", copyToKeep(mixed, emptySet(), null).id)
        assertEquals("Others' photos stay", listOf("1"), extraCopies(mixed, emptySet(), null).map { it.id })
    }

    @Test
    fun `the demo finds a chosen photo in the recycle bin and restores it`() = runTest {
        val demo = demoGallery()
        val album = demo.createAlbum(AlbumInput("Trip", "", "", ""))
        val chosen = ChosenPhoto("Copy.jpg", 1)
        val photo = demo.photo(album.id, demo.addPhoto(album.id, "batch", 0, chosen.file.copy(name = "Lake.jpg")) {})
        demo.deletePhoto(album.id, photo.id)
        val queue = UploadQueue(backgroundScope, demo, changed = {}, lostAccess = {}, work = EmptyCoroutineContext)
        queue.enqueue(album, listOf(chosen))
        val review = queue.items.map(::uploadReviews).first { it.isNotEmpty() }.single()
        assertEquals("Lake.jpg", review.duplicates.single().binned?.name)
        queue.skip(review.duplicates.map { it.id }, restore = true)
        assertEquals(ReviewResult(skipped = 0, restored = listOf("Lake.jpg")), queue.reviewed.first { it != null })
        assertEquals(listOf(photo), demo.photos(album.id))
    }
}
