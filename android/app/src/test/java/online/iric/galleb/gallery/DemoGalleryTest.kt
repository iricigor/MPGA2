package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class DemoGalleryTest {
    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com", capacity = 10) { file ->
        if (file.name == "broken.jpg") rejectUpload("Broken.")
        PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
    }

    @Test
    fun `creates, edits and deletes albums`() = runBlocking {
        assertTrue(demo.albumListing().items.isEmpty())
        val album = demo.createAlbum(AlbumInput(" Split ", " Sea ", " Croatia ", "2026-06-14"))
        assertEquals("Split", album.title)
        assertEquals(Role.Admin, album.details?.role)
        assertEquals("2026-06-14", album.details?.date.toString())
        assertEquals(listOf("demo.admin@example.com"), demo.members(album.id).map { it.email })

        val updated = demo.updateAlbum(album, AlbumInput("Zadar", "", "", ""))
        assertEquals(listOf(updated), demo.albumListing().items)
        assertEquals(null, updated.details?.date)
        demo.deleteAlbum(album)
        assertTrue(demo.albumListing().items.isEmpty())
        assertEquals(404, failure { demo.album(album.id) }.status)
    }

    @Test
    fun `rejects invalid albums without changing anything`() = runBlocking {
        val album = demo.createAlbum(input())
        for (invalid in listOf(input(title = " "), input(date = "2026-02-30"), input(date = "tomorrow"))) {
            assertEquals(400, failure { demo.createAlbum(invalid) }.status)
            assertEquals(400, failure { demo.updateAlbum(album, invalid) }.status)
        }
        assertEquals(listOf(album), demo.albumListing().items)
    }

    @Test
    fun `adds and removes members, but keeps the user an admin`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val self = demo.members(album).single()
        val eva = demo.addMember(album, MemberInput(" Eva ", " eva@example.com ", Role.Reader))
        assertEquals("Eva", eva.name)
        assertEquals(Role.Contributor, demo.setRole(album, eva, Role.Contributor).role)

        for (invalid in listOf(
            MemberInput("", "new@example.com", Role.Reader),
            MemberInput("New", "", Role.Reader),
            MemberInput("New", "new@example", Role.Reader),
            MemberInput("New", "EVA@example.com", Role.Reader),
            MemberInput("New", "Demo.Admin@example.com", Role.Reader),
        )) assertEquals(400, failure { demo.addMember(album, invalid) }.status)
        assertEquals(400, failure { demo.setRole(album, self, Role.Reader) }.status)
        assertEquals(400, failure { demo.removeMember(album, self) }.status)

        demo.removeMember(album, eva)
        assertEquals(listOf(self), demo.members(album))
    }

    @Test
    fun `uses the first photo as cover until another one is selected`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val first = add(album, "first.jpg")
        val second = add(album, "second.jpg")
        assertEquals(first.id, demo.album(album).details?.coverPhotoId)
        assertEquals(second.id, demo.setCover(album, second.id).details?.coverPhotoId)
        assertEquals(2, demo.album(album).details?.photoCount)

        demo.deletePhoto(album, second.id)
        assertEquals(first.id, demo.album(album).details?.coverPhotoId)
        assertEquals(404, failure { demo.setCover(album, second.id) }.status)
        demo.deletePhoto(album, first.id)
        assertEquals(null, demo.album(album).details?.coverPhotoId)
    }

    @Test
    fun `corrects the dates of several photos, or of none when one is unknown`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val first = add(album, "first.jpg")
        val second = add(album, "second.jpg")
        demo.setPhotoDate(album, listOf(first.id, second.id), "1987-07")
        assertEquals(listOf("1987-07", "1987-07"), demo.photos(album).map { it.date })

        assertEquals(404, failure { demo.setPhotoDate(album, listOf(first.id, "gone"), "1988") }.status)
        for (invalid in listOf("9999", "1987-13", "1987-02-30", "July 1987")) {
            assertEquals(400, failure { demo.setPhotoDate(album, listOf(first.id), invalid) }.status)
        }
        assertEquals("1987-07", demo.photo(album, first.id).date)
        demo.setPhotoDate(album, listOf(first.id), "")
        assertEquals("", demo.photo(album, first.id).date)
    }

    @Test
    fun `gives back exactly the bytes that were added`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val bytes = byteArrayOf(1, 2, 3)
        val photo = add(album, "photo.jpg", bytes)
        assertEquals("photo.jpg", demo.photoDetails(album, photo.id).name)
        assertEquals("Demo Admin", photo.uploader?.name)
        val reader = demo.photoReader()
        for (variant in PhotoVariant.entries) {
            reader.read(PhotoImage(album, photo.id, variant)).use { assertArrayEquals(bytes, it.readByteArray()) }
        }
    }

    @Test
    fun `refuses photos that do not fit into memory until others are deleted`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val other = demo.createAlbum(input()).id
        val photo = add(album, "first.jpg", ByteArray(6))
        assertEquals(400, failure { add(other, "second.jpg", ByteArray(5)) }.status)
        assertEquals("Broken.", failure { add(album, "broken.jpg") }.message)
        demo.deletePhoto(album, photo.id)
        add(other, "second.jpg", ByteArray(10))
        assertTrue(demo.photos(album).isEmpty())
        assertEquals(listOf("second.jpg"), demo.photos(other).map { it.name })
    }

    @Test
    fun `opens with photos from several people`() = runBlocking {
        val samples = sampleGallery("Demo Admin", "demo.admin@example.com")
        val album = samples.albumListing().items.single().id
        val uploaders = samples.photos(album).map { it.uploader?.name }
        assertEquals(setOf("Nora Sample", "Luka Sample", "Demo Admin", null), uploaders.toSet())
        assertEquals(samples.members(album).map { it.name }.toSet(), uploaders.filterNotNull().toSet())
        assertEquals(listOf(samples.self), samples.photos(album).mapNotNull { it.uploader }.filter { it.isSelf })
    }

    @Test
    fun `never shows storage`() = runBlocking {
        assertFalse(demo.albumListing().canViewStorage)
        assertEquals(403, failure { demo.storage() }.status)
    }

    private fun input(title: String = "Album", date: String = "") = AlbumInput(title, "", "", date)

    private suspend fun add(album: String, name: String, bytes: ByteArray = ByteArray(1)): Photo =
        demo.addPhoto(album, "batch", 0, UploadFile(name, bytes)) {}

    private suspend fun failure(action: suspend () -> Unit): Problem.Failed {
        try {
            action()
        } catch (e: GalleryException) {
            return e.problem as Problem.Failed
        }
        fail("Expected a gallery error")
        error("Unreachable")
    }
}
