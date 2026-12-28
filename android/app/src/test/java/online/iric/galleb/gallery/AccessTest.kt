package online.iric.galleb.gallery

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AccessTest {
    private val one = NamedAlbum("1", "One")
    private val two = NamedAlbum("2", "Two")

    private fun member(name: String, email: String, role: Role = Role.Reader, isSelf: Boolean = false, isPending: Boolean = false) =
        Member(id = email, name = name, email = email, role = role, isSelf = isSelf, etag = "", isPending = isPending)

    private val self = member("Ada", "ada@example.com", Role.Admin, isSelf = true)
    private val people = listOf(
        AlbumMembers(two, listOf(self, member("Žana Kova", "Zana@Example.com", Role.Contributor))),
        AlbumMembers(
            one,
            listOf(
                self.copy(role = Role.Contributor),
                member("Zana", "zana@example.com", isPending = true),
                member("new@example.com", "new@example.com", isPending = true),
            ),
        ),
    ).byPerson()

    @Test
    fun `lists each email once and prefers the name of somebody who signed in`() {
        assertEquals(listOf("Ada", null, "Žana Kova"), people.map { it.name })
        assertEquals(listOf(true, false, false), people.map { it.isSelf })
        assertEquals(listOf(Access(one, Role.Reader, true), Access(two, Role.Contributor, false)), people.last().albums)
    }

    @Test
    fun `one album has to meet all filters`() {
        fun found(filter: AccessFilter) =
            people.matching(filter).map { it.email.lowercase() to it.albums.map { access -> access.album.id } }
        val zana = "zana@example.com"
        assertEquals(listOf(zana to listOf("1", "2")), found(AccessFilter(text = " ZANA k")))
        assertEquals(listOf("new@example.com" to listOf("1"), zana to listOf("1")), found(AccessFilter(invitedOnly = true)))
        assertEquals(listOf("ada@example.com" to listOf("1")), found(AccessFilter(albumId = "1", role = Role.Contributor)))
        assertTrue(found(AccessFilter(role = Role.Contributor, invitedOnly = true)).isEmpty())
    }

    @Test
    fun `leaves out albums that are closed or only for reading, and names those that failed`() = runTest {
        val busy = Problem.Failed(503, null)
        val answers = mapOf<String, () -> List<Member>>(
            "open" to { listOf(self) },
            "reader" to { listOf(self.copy(role = Role.Reader), member("Secret", "secret@example.com")) },
            "closed" to { throw GalleryException(Problem.Failed(403, null)) },
            "gone" to { throw GalleryException(Problem.Failed(404, null)) },
            "busy" to { throw GalleryException(busy) },
        )
        val loaded = loadMembers(answers.keys.map { NamedAlbum(it, it) }) { answers.getValue(it)() }
        assertEquals(listOf("open"), loaded.albums.map { it.album.id })
        assertEquals(listOf(FailedMembers(NamedAlbum("busy", "busy"), busy)), loaded.failed)
    }
}
