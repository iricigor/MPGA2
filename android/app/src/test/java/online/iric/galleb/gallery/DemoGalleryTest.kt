package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class DemoGalleryTest {
    private var picture: suspend (PhotoSize, PhotoEdit) -> EditedPicture = { _, edit -> EditedPicture(byteArrayOf(9), 2 + edit.turns, 1) }
    private val demo = DemoGallery(
        "Demo Admin", "demo.admin@example.com", capacity = 10, render = { _, size, edit -> picture(size, edit) },
    ) { file ->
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
            MemberInput("New", "", Role.Reader),
            MemberInput("New", "new@example", Role.Reader),
        )) assertEquals(400, failure { demo.addMember(album, invalid) }.status)
        assertEquals(400, failure { demo.addMember(album, MemberInput("New", "Demo.Admin@example.com", Role.Reader)) }.status)
        assertEquals(Role.Contributor, demo.members(album).first { it.id == eva.id }.role)
        assertEquals(400, failure { demo.setRole(album, self, Role.Reader) }.status)
        assertEquals(400, failure { demo.removeMember(album, self) }.status)

        demo.removeMember(album, eva)
        assertEquals(listOf(self), demo.members(album))
    }

    @Test
    fun `gives somebody who is already a member the newest role`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val eva = demo.addMember(album, MemberInput("Eva", "eva@example.com", Role.Admin))
        assertEquals(null, eva.previousRole)

        val changed = demo.addMember(album, MemberInput(" ", "EVA@example.com", Role.Reader))
        assertEquals(eva.copy(role = Role.Reader, previousRole = Role.Admin), changed)
        assertEquals(eva.copy(role = Role.Reader), demo.members(album).single { !it.isSelf })
        val latest = demo.activity(album).entries.first()
        assertEquals(ActivityType.MemberRole, latest.type)
        assertEquals(Role.Admin to Role.Reader, latest.previousRole to latest.role)

        assertEquals(ALREADY_MEMBER, failure { demo.addMember(album, MemberInput("", "eva@example.com", Role.Reader)) }.code)
        val renamed = demo.addMember(album, MemberInput("Eva M.", "eva@example.com", Role.Reader))
        assertEquals("Eva M." to Role.Reader, renamed.name to renamed.previousRole)
        assertEquals("a new name is not a new role", 1, demo.activity(album).entries.count { it.type == ActivityType.MemberRole })
    }

    @Test
    fun `adds a member by email only, whom activity does not name`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val member = demo.addMember(album, MemberInput(" ", "new@example.com", Role.Reader))
        assertEquals("new@example.com", member.name)
        assertEquals(null, member.knownName)
        assertEquals("", demo.activity(album).entries.first { it.type == ActivityType.MemberAdded }.person?.name)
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
    fun `an edit is shared, can be continued and leads back to the untouched photo`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val bytes = byteArrayOf(1, 2, 3)
        val id = add(album, "photo.jpg", bytes).id
        suspend fun shown() = PhotoVariant.entries.map { variant ->
            demo.photoReader().read(demo.photo(album, id).image(album, variant)).use { it.readByteArray().toList() }
        }
        val turned = NO_EDIT.copy(turns = 1)
        val edited = demo.editPhoto(album, id, turned, 0)
        assertEquals(listOf(turned, 1, 3, 1), listOf(edited.edit, edited.editVersion, edited.shownWidth, edited.shownHeight))
        assertEquals(4 to 3, edited.width to edited.height)
        assertEquals(listOf(listOf<Byte>(9), listOf<Byte>(9), bytes.toList(), bytes.toList()), shown())
        assertEquals(1, demo.album(album).details?.coverVersion)

        // Somebody else saves meanwhile, or the picture cannot be created. Both leave everything as it was.
        val bright = turned.copy(brightness = 5)
        val conflict = assertThrows(GalleryException::class.java) { runBlocking { demo.editPhoto(album, id, bright, 0) } }
        assertEquals(Problem.PhotoEdited(edited), conflict.problem)
        picture = { _, _ -> throw GalleryException(Problem.Failed(400, "No memory.")) }
        assertEquals(400, failure { demo.editPhoto(album, id, bright, 1) }.status)
        assertEquals(edited, demo.photo(album, id))
        // The same steps again are no conflict, as after an answer that got lost.
        picture = { _, _ -> EditedPicture(byteArrayOf(8), 1, 1) }
        assertEquals(edited, demo.editPhoto(album, id, turned, 0))
        assertEquals(2, demo.editPhoto(album, id, bright, 1).editVersion)

        // Steps without an effect are a revert.
        val reverted = demo.editPhoto(album, id, NO_EDIT, 2)
        assertEquals(listOf(null, 3, 0), listOf(reverted.edit, reverted.editVersion, reverted.shownWidth))
        assertTrue(shown().all { it == bytes.toList() })
    }

    @Test
    fun `an edit goes through the recycle bin and to another album with its photo`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val id = add(album, "photo.jpg").id
        val edited = demo.editPhoto(album, id, NO_EDIT.copy(turns = 1), 0)
        demo.deletePhoto(album, id)
        demo.restorePhoto(album, id)
        assertEquals(edited, demo.photo(album, id))
        val other = demo.createAlbum(input()).id
        demo.movePhotos(album, listOf(id), other)
        val moved = demo.photos(other).single()
        assertEquals(edited.edit to edited.shownWidth, moved.edit to moved.shownWidth)
        demo.photoReader().read(moved.image(other, PhotoVariant.Preview)).use { assertArrayEquals(byteArrayOf(9), it.readByteArray()) }
    }

    @Test
    fun `refuses photos that do not fit into memory until others are deleted`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val other = demo.createAlbum(input()).id
        val photo = add(album, "first.jpg", ByteArray(6))
        assertEquals(400, failure { add(other, "second.jpg", ByteArray(5)) }.status)
        assertEquals("Broken.", failure { add(album, "broken.jpg") }.message)
        demo.deletePhoto(album, photo.id)
        assertEquals(400, failure { add(other, "second.jpg", ByteArray(5)) }.status)
        demo.deletePermanently(album, photo.id)
        add(other, "second.jpg", ByteArray(10))
        assertTrue(demo.photos(album).isEmpty())
        assertEquals(listOf("second.jpg"), demo.photos(other).map { it.name })
    }

    @Test
    fun `keeps deleted photos in the recycle bin until they are restored or deleted for good`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val (first, second, third) = listOf("first.jpg", "second.jpg", "third.jpg").map { add(album, it) }
        demo.setPhotoDate(album, listOf(first.id), "1987-07")
        demo.deletePhoto(album, first.id)
        demo.deletePhoto(album, second.id)
        assertEquals(1, demo.album(album).details?.photoCount)
        assertEquals(404, failure { demo.photo(album, first.id) }.status)
        assertEquals(404, failure { demo.photoReader().read(PhotoImage(album, first.id, PhotoVariant.Preview)) }.status)
        demo.photoReader().read(PhotoImage(album, first.id, PhotoVariant.Preview, isBinned = true)).close()
        val bin = demo.recycleBin(album)
        assertEquals(listOf(second.id, first.id), bin.map { it.photo.id })
        assertEquals("Demo Admin", bin[0].deletedBy)
        assertEquals(30, bin[0].daysLeft())

        // Where it was, and with the corrected date.
        demo.restorePhoto(album, first.id)
        assertEquals(listOf(first.copy(date = "1987-07"), third), demo.photos(album))
        assertEquals(404, failure { demo.restorePhoto(album, first.id) }.status)
        assertEquals(404, failure { demo.deletePermanently(album, first.id) }.status)

        demo.emptyBin(album, bin[0].deletedAt)
        assertTrue(demo.recycleBin(album).isEmpty())
        assertEquals(404, failure { demo.restorePhoto(album, second.id) }.status)
        assertEquals(2, demo.photos(album).size)
    }

    @Test
    fun `keeps captions, tags and favorites through the recycle bin`() = runBlocking {
        val album = demo.createAlbum(input("Split")).id
        val photo = add(album, "photo.jpg")
        assertEquals(Description(canEdit = true), photo.description)
        val saved = demo.describePhoto(album, photo.id, Description(" Dawn ", listOf(" Old  town", "old town", "Sea"), 0)).description
        assertEquals(Description("Dawn", listOf("Old town", "Sea"), 1, canEdit = true), saved)
        try {
            demo.describePhoto(album, photo.id, Description("Dusk", version = 0))
            fail("Expected a conflict")
        } catch (e: GalleryException) {
            assertEquals(Problem.DescriptionChanged(saved!!), e.problem)
        }
        for (invalid in listOf(
            Description("a".repeat(CAPTION_LIMIT + 1)), Description(tags = List(TAG_LIMIT + 1) { "$it" }),
            Description(tags = listOf("a".repeat(TAG_LENGTH + 1))),
        )) assertEquals(400, failure { demo.describePhoto(album, photo.id, invalid.copy(version = 1)) }.status)

        demo.setFavorite(album, photo.id, true)
        val favorite = Favorite(photo.copy(description = saved, isFavorite = true), album, "Split")
        assertEquals(listOf(favorite), demo.favorites())
        demo.deletePhoto(album, photo.id)
        assertEquals(emptyList<Favorite>(), demo.favorites())
        demo.restorePhoto(album, photo.id)
        assertEquals(listOf(favorite), demo.favorites())
        demo.setFavorite(album, photo.id, false)
        assertEquals(emptyList<Favorite>(), demo.favorites())
    }

    @Test
    fun `finds identical photos of the same album only`() = runBlocking {
        val album = demo.createAlbum(input()).id
        val other = demo.createAlbum(input()).id
        val binned = add(album, "binned.jpg", byteArrayOf(1))
        demo.deletePhoto(album, binned.id)
        val photo = add(album, "photo.jpg", byteArrayOf(2))
        add(other, "other.jpg", byteArrayOf(3))
        val digests = (1..3).map { sha256(byteArrayOf(it.toByte())) }
        assertEquals(
            setOf(KnownPhoto(digests[0], binned.id, "binned.jpg", inBin = true), KnownPhoto(digests[1], photo.id, "photo.jpg")),
            demo.findPhotos(album, digests).toSet(),
        )
    }

    @Test
    fun `opens with photos from several people`() = runBlocking {
        val samples = sampleGallery("Demo Admin", "demo.admin@example.com")
        val album = samples.albumListing().items.first { it.title == "Sample weekend" }.id
        val uploaders = samples.photos(album).map { it.uploader?.name }
        assertEquals(setOf("Nora Sample", "Luka Sample", "Demo Admin", null), uploaders.toSet())
        assertEquals(samples.members(album).filter { !it.isPending }.map { it.name }.toSet(), uploaders.filterNotNull().toSet())
        assertEquals(listOf(samples.self), samples.photos(album).mapNotNull { it.uploader }.filter { it.isSelf })
    }

    @Test
    fun `moves photos with their details, and leaves the reactions behind`() = runBlocking {
        val samples = sampleGallery("Demo Admin", "demo.admin@example.com")
        val (weekend, autumn) = listOf("Sample weekend", "Autumn in Šarac").map { title ->
            samples.albumListing().items.single { it.title == title }.id
        }
        val before = samples.photos(weekend)
        val lake = before.first { it.name == "Lakeside.jpg" }
        val hills = before.first { it.name == "Morning hills.jpg" }
        samples.setCover(weekend, lake.id)

        val done = samples.movePhotos(weekend, listOf(lake.id, hills.id, "unknown"), autumn)
        assertEquals(
            mapOf(lake.id to PhotoOutcome.Done, hills.id to PhotoOutcome.Done, "unknown" to PhotoOutcome.Skipped(SkipReason.Gone)), done,
        )
        assertEquals("asking again changes nothing", PhotoOutcome.Done, samples.movePhotos(weekend, listOf(lake.id), autumn)[lake.id])
        assertEquals(before - setOf(lake, hills), samples.photos(weekend))
        assertEquals(samples.photos(weekend).first().id, samples.album(weekend).details?.coverPhotoId)
        val arrived = samples.photos(autumn).drop(4)
        assertEquals(setOf("Lakeside.jpg", "Morning hills.jpg"), arrived.map { it.name }.toSet())
        val moved = arrived.first { it.name == "Lakeside.jpg" }
        assertEquals(
            lake.copy(id = moved.id, digest = moved.digest, isFavorite = false, reactionCount = 0, commentCount = 0), moved,
        )
        assertTrue(samples.favorites().isEmpty())

        val out = samples.activity(weekend).entries.first()
        assertEquals(Triple(ActivityType.PhotosMovedOut, 2, "Autumn in Šarac"), Triple(out.type, out.count, out.otherAlbum?.title))
        val into = samples.activity(autumn).entries.first()
        assertEquals(Triple(ActivityType.PhotosMovedIn, 2, "Sample weekend"), Triple(into.type, into.count, into.otherAlbum?.title))
        assertEquals(arrived.map { it.id }.toSet(), into.photoIds.toSet())

        assertEquals(PhotoPlace(autumn, moved.id), failure { samples.photo(weekend, lake.id) }.movedTo)
        samples.deletePhoto(autumn, moved.id)
        assertEquals(false to null, failure { samples.photo(weekend, lake.id) }.let { it.isMoved to it.movedTo })
        assertEquals(400, failure { samples.movePhotos(autumn, listOf(moved.id), autumn) }.status)
    }

    @Test
    fun `never shows storage`() = runBlocking {
        assertFalse(demo.albumListing().canViewStorage)
        assertEquals(403, failure { demo.storage() }.status)
    }

    private fun input(title: String = "Album", date: String = "") = AlbumInput(title, "", "", date)

    private suspend fun add(album: String, name: String, bytes: ByteArray = ByteArray(1)): Photo =
        demo.photo(album, demo.addPhoto(album, "batch", 0, UploadFile(name, bytes)) {})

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
