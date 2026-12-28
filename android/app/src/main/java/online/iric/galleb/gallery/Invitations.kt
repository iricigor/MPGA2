package online.iric.galleb.gallery

enum class InvitationState {
    /** Not tried yet. */
    Waiting,
    Added,

    /** The person already had access, so nothing changed. */
    Known,
    Failed,
}

/** What became of one album in which a person gets access. */
data class AlbumInvitation(
    val albumId: String,
    val title: String,
    val state: InvitationState = InvitationState.Waiting,
    val problem: Problem? = null,
) {
    val isOpen: Boolean get() = state == InvitationState.Waiting || state == InvitationState.Failed
}

/** @property refusal why no album would accept the person. Nothing was added then. */
data class InvitationRun(val invitations: List<AlbumInvitation>, val refusal: Problem? = null)

/** Adds one person to each album that is still open, one after another. A failure does not stop the others. */
suspend fun inviteToAlbums(
    invitations: List<AlbumInvitation>,
    isStopped: () -> Boolean = { false },
    onProgress: (settled: Int) -> Unit = {},
    add: suspend (albumId: String) -> Unit,
): InvitationRun {
    val results = invitations
        .map { if (it.isOpen) it.copy(state = InvitationState.Waiting, problem = null) else it }
        .toMutableList()
    var settled = 0
    for ((index, invitation) in results.toList().withIndex()) {
        if (!invitation.isOpen) continue
        if (isStopped()) break
        results[index] = try {
            add(invitation.albumId)
            invitation.copy(state = InvitationState.Added)
        } catch (e: GalleryException) {
            val failure = e.problem as? Problem.Failed
            when {
                failure?.code == ALREADY_MEMBER -> invitation.copy(state = InvitationState.Known)
                failure?.status == 400 && results.none { it.state == InvitationState.Added } ->
                    return InvitationRun(results, failure)
                else -> invitation.copy(state = InvitationState.Failed, problem = e.problem)
            }
        }
        onProgress(++settled)
    }
    return InvitationRun(results)
}
