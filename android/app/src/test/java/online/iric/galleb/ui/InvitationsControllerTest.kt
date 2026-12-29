package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.ALREADY_MEMBER
import online.iric.galleb.gallery.AlbumInvitation
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.InvitationState
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.MemberInput
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class InvitationsControllerTest {
    private val input = MemberInput("", "eva@example.com", Role.Contributor)
    private val albums = listOf("a", "b", "c").map { AlbumInvitation(it, "Album $it") }
    private val asked = mutableListOf<String>()
    private var refreshed = 0
    private val added = Member("eva", "Eva", input.email, input.role, isSelf = false, etag = "")
    private var answer: suspend (String) -> Member = { added }
    private var people: suspend (String) -> List<Member> = { emptyList() }
    private val controller = InvitationsController(
        CoroutineScope(Dispatchers.Unconfined),
        members = { people(it) },
        add = { id, person ->
            assertEquals(input, person)
            asked += id
            answer(id)
        },
        onAdded = { refreshed++ },
    )
    private val states get() = controller.state.value?.invitations?.map { it.state }

    @Test
    fun `goes on after a failure, and tries only what failed again`() {
        answer = { id ->
            when (id) {
                "a" -> fail(409, ALREADY_MEMBER)
                "b" -> throw GalleryException(Problem.Offline)
                else -> added
            }
        }
        controller.start(input, albums)
        assertEquals(listOf(InvitationState.Known, InvitationState.Failed, InvitationState.Added), states)
        assertEquals(Problem.Offline, controller.state.value?.invitations?.get(1)?.problem)
        assertEquals(1, refreshed)

        asked.clear()
        answer = { added }
        controller.retry()
        assertEquals(listOf("b"), asked)
        assertEquals(listOf(InvitationState.Known, InvitationState.Added, InvitationState.Added), states)
        assertEquals(2, refreshed)
        controller.close()
        assertNull(controller.state.value)
    }

    @Test
    fun `tells a changed role from a new member and from the same role`() {
        answer = { id ->
            when (id) {
                "a" -> added.copy(previousRole = Role.Admin)
                "b" -> added.copy(previousRole = added.role)
                else -> fail(400)
            }
        }
        controller.start(input, albums)
        assertEquals(listOf(InvitationState.Changed, InvitationState.Known, InvitationState.Failed), states)
        assertEquals(Role.Admin, controller.state.value?.invitations?.first()?.previousRole)
        assertEquals("the list shows the new role", 1, refreshed)
    }

    @Test
    fun `knows the current role in each album, except where the people cannot be loaded`() = runBlocking {
        val self = Member("me", "Me", "me@example.com", Role.Admin, isSelf = true, etag = "")
        val eva = added.copy(role = Role.Admin)
        people = { id ->
            when (id) {
                "a" -> listOf(self, eva)
                "b" -> listOf(self)
                else -> throw GalleryException(Problem.Offline)
            }
        }
        val found = controller.current(albums.map { NamedAlbum(it.albumId, it.title) }, " EVA@example.com ")
        assertEquals(mapOf("a" to eva, "b" to null), found)
    }

    @Test
    fun `asks no other album when the person is refused`() {
        answer = { fail(400) }
        controller.start(input, albums)
        assertEquals(listOf("a"), asked)
        assertEquals(400, (controller.state.value?.refusal as Problem.Failed).status)
        assertEquals(0, refreshed)
    }

    @Test
    fun `stops after the current album`() {
        val done = CompletableDeferred<Unit>()
        answer = { done.await(); added }
        controller.start(input, albums)
        controller.stop()
        controller.close()
        assertNotNull("A running job cannot be closed", controller.state.value)
        done.complete(Unit)
        assertEquals(listOf(InvitationState.Added, InvitationState.Waiting, InvitationState.Waiting), states)
    }

    private fun fail(status: Int, code: String? = null): Nothing = throw GalleryException(Problem.Failed(status, null, code))
}
