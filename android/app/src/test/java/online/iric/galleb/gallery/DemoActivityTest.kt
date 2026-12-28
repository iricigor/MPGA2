package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.ActivityType.AlbumDate
import online.iric.galleb.gallery.ActivityType.AlbumRenamed
import online.iric.galleb.gallery.ActivityType.MemberAdded
import online.iric.galleb.gallery.ActivityType.MemberJoined
import online.iric.galleb.gallery.ActivityType.MemberRemoved
import online.iric.galleb.gallery.ActivityType.MemberRole
import online.iric.galleb.gallery.ActivityType.PhotosAdded
import online.iric.galleb.gallery.ActivityType.PhotosBinned
import online.iric.galleb.gallery.ActivityType.PhotosRestored
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoActivityTest {
    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com") { file ->
        PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
    }
    private val album = runBlocking { demo.createAlbum(AlbumInput("Alps", "", "", "")) }

    @Test
    fun `records changes of the album and its members, but nothing that stays the same`() = runBlocking {
        val before = Instant.now().minusMillis(1)
        demo.updateAlbum(album, AlbumInput("Alps", "Hiking", "Chamonix", ""))
        demo.updateAlbum(album, AlbumInput("High Alps", "", "", "2026-07-14"))
        val eva = demo.addMember(album.id, MemberInput("Eva", "eva@example.com", Role.Reader))
        demo.setRole(album.id, eva, Role.Reader)
        demo.setRole(album.id, eva, Role.Contributor)
        demo.removeMember(album.id, demo.members(album.id).single { !it.isSelf })

        val entries = entries()
        assertEquals(listOf(MemberRemoved, MemberRole, MemberAdded, AlbumDate, AlbumRenamed), entries.map { it.type })
        assertTrue(entries.all { it.actor.isSelf && Instant.parse(it.at) in before..Instant.now().plusSeconds(1) })
        assertTrue(entries.take(3).all { it.person?.name == "Eva" })
        assertTrue(entries[0].wasInvited)
        assertEquals(Role.Reader to Role.Contributor, entries[1].previousRole to entries[1].role)
        assertEquals(Role.Reader, entries[2].role)
        assertEquals("2026-07-14", entries[3].date)
        assertEquals("Alps" to "High Alps", entries[4].previousTitle to entries[4].title)
        assertFalse(entries.joinToString().contains("@"))
    }

    @Test
    fun `makes one entry of an upload and of photos moved together`() = runBlocking {
        val first = List(5) { add("first", "$it.jpg") }
        val other = add("second", "other.jpg")
        assertEquals(listOf(1 to listOf(other.id), 5 to first.take(4).map { it.id }), entries().map { it.count to it.photoIds })

        demo.deletePhoto(album.id, first[0].id)
        demo.deletePhoto(album.id, first[1].id)
        val binned = entries()
        assertEquals(listOf(PhotosBinned, PhotosAdded, PhotosAdded), binned.map { it.type })
        assertEquals(listOf(2, 1, 5), binned.map { it.count })
        assertEquals("no photo of the bin is shown", listOf(0, 1, 3), binned.map { it.photoIds.size })

        demo.restorePhoto(album.id, first[0].id)
        assertEquals(listOf(PhotosRestored, PhotosBinned, PhotosAdded, PhotosAdded), entries().map { it.type })
        assertEquals(listOf(first[0].id), entries().first().photoIds)
    }

    @Test
    fun `forgets photos and albums that are gone for good`() = runBlocking {
        val photo = add("batch", "a.jpg")
        demo.deletePhoto(album.id, photo.id)
        demo.emptyBin(album.id, Instant.now().plusSeconds(1).toString())
        assertEquals(emptyList<ActivityEntry>(), entries())
        demo.deleteAlbum(album)
        assertEquals(404, (problem { demo.activity(album.id) } as Problem.Failed).status)
    }

    @Test
    fun `marks what others did until the user looks`() = runBlocking {
        add("batch", "a.jpg")
        assertFalse("own changes are no news", demo.album(album.id).details!!.newActivity)

        val samples = sampleGallery("Demo Admin", "demo.admin@example.com")
        val shared = samples.albumListing().items.single { it.title == "Sample weekend" }
        assertTrue(shared.details!!.newActivity)
        assertEquals(90, shared.details.activityDays)
        val latest = samples.activity(shared.id).latest
        assertFalse(samples.markActivitySeen(shared.id, latest).details!!.newActivity)
        assertFalse(samples.albumListing().items.single { it.title == "Sample weekend" }.details!!.newActivity)
    }

    @Test
    fun `opens with sample activity and one pending invitation`() = runBlocking {
        val samples = sampleGallery("Demo Admin", "demo.admin@example.com")
        val shared = samples.albumListing().items.single { it.title == "Sample weekend" }
        val entries = samples.activity(shared.id).entries
        assertEquals(
            listOf(
                MemberAdded, AlbumRenamed, PhotosAdded, PhotosAdded, MemberRole, MemberJoined, PhotosAdded, MemberJoined,
                MemberAdded, MemberAdded,
            ),
            entries.map { it.type },
        )
        assertEquals(entries.map { it.at }.sortedDescending(), entries.map { it.at })
        assertEquals(listOf(1, 2, 2), entries.filter { it.type == PhotosAdded }.map { it.count })
        val start = Instant.now().minus(Duration.ofDays(90))
        assertTrue(entries.all { Instant.parse(it.at) in start..Instant.now() })

        val pending = samples.members(shared.id).single { it.isPending }
        assertEquals("Mira Sample", pending.name)
        assertEquals(entries.first().at, pending.addedAt)
        samples.removeMember(shared.id, pending)
        assertTrue(samples.activity(shared.id).entries.first().let { it.type == MemberRemoved && it.wasInvited })
    }

    private suspend fun entries() = demo.activity(album.id).entries

    private suspend fun add(batch: String, name: String): Photo =
        demo.addPhoto(album.id, batch, 0, UploadFile(name, name.toByteArray())) {}

    private suspend fun problem(action: suspend () -> Unit): Problem? = try {
        action()
        null
    } catch (e: GalleryException) {
        e.problem
    }
}
