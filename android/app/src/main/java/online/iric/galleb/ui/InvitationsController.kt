package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.AlbumInvitation
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.MemberInput
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.currentMembers
import online.iric.galleb.gallery.inviteToAlbums

/**
 * @property total how many albums this attempt is about.
 * @property settled how many of them have a result.
 * @property refusal why no album would accept the person.
 */
data class InvitationsState(
    val input: MemberInput,
    val invitations: List<AlbumInvitation>,
    val total: Int,
    val settled: Int = 0,
    val isRunning: Boolean = true,
    val isStopping: Boolean = false,
    val refusal: Problem? = null,
)

/**
 * Gives one person access to several albums, or another role where they already have access.
 *
 * @param members loads the people of one album.
 * @param add gives access to one album.
 * @param onAdded called after each attempt that settled an album: the person now has the role there.
 */
class InvitationsController(
    private val scope: CoroutineScope,
    private val members: suspend (albumId: String) -> List<Member>,
    private val add: suspend (albumId: String, input: MemberInput) -> Member,
    private val onAdded: suspend () -> Unit,
) {
    private val _state = MutableStateFlow<InvitationsState?>(null)
    val state = _state.asStateFlow()

    /** What the person is in each album now. */
    suspend fun current(albums: List<NamedAlbum>, email: String): Map<String, Member?> = currentMembers(albums, email, members)

    fun start(input: MemberInput, invitations: List<AlbumInvitation>) {
        if (_state.value?.isRunning != true) run(input, invitations)
    }

    /** Tries the albums again that are not done. */
    fun retry() {
        _state.value?.let { start(it.input, it.invitations) }
    }

    /** Stops after the album that is on its way. */
    fun stop() = _state.update { it?.copy(isStopping = true) }

    /** Forgets the result. */
    fun close() = _state.update { state -> state?.takeIf { it.isRunning } }

    private fun run(input: MemberInput, invitations: List<AlbumInvitation>) {
        _state.value = InvitationsState(input, invitations, total = invitations.count { it.isOpen })
        scope.launch {
            val run = inviteToAlbums(
                invitations,
                isStopped = { _state.value?.isStopping == true },
                onProgress = { settled -> _state.update { it?.copy(settled = settled) } },
            ) { add(it, input) }
            if (run.invitations.count { it.isOpen } < invitations.count { it.isOpen }) onAdded()
            _state.update { it?.copy(invitations = run.invitations, refusal = run.refusal, isRunning = false) }
        }
    }
}
