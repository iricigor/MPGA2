package online.iric.galleb.gallery

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DuplicatesTest {
    @Test
    fun `files are matched by content with the album, its recycle bin and each other`() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256("abc".toByteArray()))
        val known = KnownPhoto("x", "1", "Lake.jpg", inBin = true)
        val files = listOf(
            "Copy.jpg" to "x", "New.jpg" to "y", "New (1).jpg" to "y", "Unreadable.jpg" to "", "Unreadable.jpg" to "",
        ).map { (name, digest) -> ChosenFile(name, digest) }
        assertEquals(
            listOf(Match.Existing(known), null, Match.Chosen("New.jpg"), null, null),
            matchFiles(files, listOf(known)),
        )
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

    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com") { file ->
        PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
    }
    private val uploaded = mutableListOf<String>()
    private val refreshed = mutableListOf<String>()

    private fun TestScope.check(api: GallerySource = demo) =
        UploadCheck(backgroundScope, api, { _, sources -> uploaded += sources.map { it.name } }, { refreshed += it })

    private fun source(name: String, content: Int) = UploadSource(name) { UploadFile(name, byteArrayOf(content.toByte())) }

    private suspend fun add(album: Album, name: String, content: Int) =
        demo.photo(album.id, demo.addPhoto(album.id, "batch", 0, UploadFile(name, byteArrayOf(content.toByte()))) {})

    private suspend fun UploadCheck.await(done: (UploadCheckState) -> Boolean): UploadCheckState =
        state.first { done(it) }

    @Test
    fun `uploads new files at once, and duplicates only when asked to`() = runTest {
        val album = demo.createAlbum(AlbumInput("Trip", "", "", ""))
        add(album, "lake.jpg", 1)
        val check = check()
        check.start(album, listOf(source("new.jpg", 2)))
        check.await { it is UploadCheckState.Idle }
        assertEquals(listOf("new.jpg"), uploaded)

        val chosen = listOf(source("copy.jpg", 1), source("other.jpg", 3), source("again.jpg", 3))
        check.start(album, chosen)
        val asked = check.await { it is UploadCheckState.Asking } as UploadCheckState.Asking
        assertEquals(listOf("copy.jpg", "again.jpg"), asked.duplicates.map { it.first })
        assertEquals("Nothing before the answer", listOf("new.jpg"), uploaded)
        check.cancel()
        assertEquals(listOf("new.jpg"), uploaded)

        check.start(album, chosen)
        check.await { it is UploadCheckState.Asking }
        check.skip(restore = true)
        assertEquals(
            UploadCheckState.Done(album.id, skipped = 2, restored = emptyList(), problems = emptyList()),
            check.await { it is UploadCheckState.Done },
        )
        testScheduler.runCurrent()
        assertEquals(listOf("new.jpg", "other.jpg"), uploaded)

        check.start(album, chosen)
        check.await { it is UploadCheckState.Asking }
        check.uploadAll()
        assertEquals(chosen.map { it.name }, uploaded.drop(2))
        assertTrue(refreshed.isEmpty())
    }

    @Test
    fun `restores an identical photo from the recycle bin instead of uploading it`() = runTest {
        val album = demo.createAlbum(AlbumInput("Trip", "", "", ""))
        val photo = add(album, "lake.jpg", 1)
        demo.deletePhoto(album.id, photo.id)
        val check = check()
        suspend fun ask() {
            check.start(album, listOf(source("copy.jpg", 1)))
            check.await { it is UploadCheckState.Asking }
        }
        ask()
        check.skip(restore = false)
        assertEquals(1, (check.await { it is UploadCheckState.Done } as UploadCheckState.Done).skipped)
        assertTrue(demo.photos(album.id).isEmpty())

        ask()
        check.skip(restore = true)
        assertEquals(
            UploadCheckState.Done(album.id, skipped = 0, restored = listOf("lake.jpg"), problems = emptyList()),
            check.await { it is UploadCheckState.Done },
        )
        testScheduler.runCurrent()
        assertEquals(listOf(photo), demo.photos(album.id))
        assertEquals(listOf(album.id), refreshed)
        assertTrue(uploaded.isEmpty())
    }

    @Test
    fun `uploads without a warning when the gallery cannot be asked`() = runTest {
        val album = demo.createAlbum(AlbumInput("Trip", "", "", ""))
        add(album, "lake.jpg", 1)
        val unable = object : GallerySource by demo {
            override suspend fun findPhotos(albumId: String, digests: Collection<String>): List<KnownPhoto> =
                throw GalleryException(Problem.Failed(404, null))
        }
        val check = check(unable)
        check.start(album, listOf(source("copy.jpg", 1)))
        check.await { it is UploadCheckState.Idle }
        assertEquals(listOf("copy.jpg"), uploaded)
    }
}
