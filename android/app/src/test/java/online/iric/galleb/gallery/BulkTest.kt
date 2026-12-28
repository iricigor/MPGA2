package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BulkTest {
    private val demo = sampleGallery("Demo Admin", "demo.admin@example.com")

    @Test
    fun `a delete that fails in part goes on and is completed by a retry`() = runBlocking {
        val album = album("Sample weekend")
        val ids = demo.photos(album.id).map(Photo::id)
        val answers = mutableMapOf(ids[1] to 503, ids[2] to 403, ids[3] to 404)
        val source = object : GallerySource by demo {
            override suspend fun deletePhoto(albumId: String, photoId: String): Deletion {
                answers[photoId]?.let { throw GalleryException(Problem.Failed(it, "The gallery is busy.")) }
                return demo.deletePhoto(albumId, photoId)
            }
        }
        val progress = mutableListOf<Int>()
        val first = runBulk(ids, onProgress = progress::add, work = source.deleting(album.id))
        assertEquals(
            BulkResult(
                done = 3, mapOf(SkipReason.Forbidden to 1, SkipReason.Gone to 1), left = listOf(ids[1]),
                problem = Problem.Failed(503, "The gallery is busy."),
            ),
            first,
        )
        assertEquals(listOf(1, 1, 2, 3, 4, 5), progress)

        answers.clear()
        val both = runBulk(first.left, work = source.deleting(album.id)).after(first)
        assertEquals(BulkResult(done = 4, first.skipped), both)
        assertEquals(listOf(ids[2], ids[3]), demo.photos(album.id).map(Photo::id))
        assertEquals(4, demo.recycleBin(album.id).size)
    }

    @Test
    fun `ends when nothing works any more, and when it is stopped`() = runBlocking {
        val ids = listOf("a", "b", "c", "d", "e")
        val tried = mutableListOf<String>()
        suspend fun failing(problem: Problem) = runBulk(ids) { tried += it; throw GalleryException(problem) }
        assertEquals(BulkResult(left = ids, problem = Problem.Offline), failing(Problem.Offline))
        assertEquals(listOf("a", "b", "c"), tried)
        tried.clear()
        failing(Problem.SignedOut("Sign in again."))
        assertEquals(listOf("a"), tried)

        var isStopped = false
        val result = runBulk(ids, size = 2, isStopped = { isStopped }) { some ->
            isStopped = true
            some.associateWith { PhotoOutcome.Done }
        }
        assertEquals(BulkResult(done = 2, left = listOf("c", "d", "e"), isStopped = true), result)
    }

    @Test
    fun `an interrupted move is asked for again, and a refused one is not`() = runBlocking {
        val weekend = album("Sample weekend")
        val autumn = album("Autumn in Šarac")
        val ids = demo.photos(weekend.id).take(3).map(Photo::id)
        var requests = 0
        var problem: Problem = Problem.Offline
        val source = object : GallerySource by demo {
            override suspend fun movePhotos(albumId: String, photoIds: List<String>, targetId: String): Map<String, PhotoOutcome> {
                requests++
                if (problem is Problem.Failed) throw GalleryException(problem)
                return demo.movePhotos(albumId, photoIds, targetId).also { if (requests == 1) throw GalleryException(problem) }
            }
        }
        assertEquals(BulkResult(done = 3), runBulk(ids, size = 10, work = source.moving(weekend.id, autumn.id)))
        assertEquals(2, requests)
        assertEquals(7, demo.photos(autumn.id).size)
        assertEquals(3, demo.photos(weekend.id).size)

        requests = 0
        problem = Problem.Failed(403, "You cannot add photos to this album.")
        val rest = demo.photos(weekend.id).map(Photo::id)
        assertEquals(BulkResult(left = rest, problem = problem), runBulk(rest, work = source.moving(weekend.id, autumn.id)))
        assertEquals(1, requests)
    }

    @Test
    fun `tags keep what somebody else saved meanwhile`() = runBlocking {
        val album = demo.createAlbum(AlbumInput("Tags", "", "", ""))
        demo.movePhotos(album("Sample weekend").id, demo.photos(album("Sample weekend").id).take(3).map(Photo::id), album.id)
        val (first, second, third) = demo.photos(album.id)
        demo.describePhoto(album.id, first.id, first.description!!.copy(tags = listOf("Sea", "old")))
        demo.describePhoto(album.id, second.id, second.description!!.copy(tags = List(TAG_LIMIT) { "tag $it" }))
        demo.describePhoto(album.id, third.id, third.description!!.copy(tags = emptyList()))
        val seen = demo.photos(album.id)
        val latest = demo.describePhoto(album.id, first.id, seen[0].description!!.copy(caption = "Theirs", tags = listOf("Theirs", "old")))

        val result = runBulk(seen.map(Photo::id), work = demo.tagging(album.id, seen, add = listOf("sea"), remove = listOf("OLD")))
        assertEquals(BulkResult(done = 2, mapOf(SkipReason.TooManyTags to 1)), result)
        val tagged = demo.photos(album.id)
        assertEquals(listOf(listOf("Theirs", "sea"), List(TAG_LIMIT) { "tag $it" }, listOf("sea")), tagged.map { it.description?.tags })
        assertEquals("Theirs", tagged[0].description?.caption)
        assertNotEquals(latest.description?.version, tagged[0].description?.version)
    }

    @Test
    fun `counts how many photos have a tag`() = runBlocking {
        val photos = listOf(listOf("Sea", "Sun"), listOf("sea"), emptyList()).mapIndexed { index, tags ->
            Photo("$index", "p", canDelete = true, contentType = "image/jpeg", description = Description(tags = tags, canEdit = true))
        }
        assertEquals(mapOf("sea" to 2, "sun" to 1), countTags(photos).associate { it.first.lowercase() to it.second })
        assertTrue(countTags(emptyList()).isEmpty())
    }

    private suspend fun album(title: String) = demo.albumListing().items.single { it.title == title }
}
