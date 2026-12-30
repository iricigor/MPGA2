package online.iric.galleb.gallery

import java.util.Locale

enum class InvitationState {
    /** Not tried yet. */
    Waiting,
    Added,

    /** The person already had access, and now has another role. */
    Changed,

    /** The person already had this role. */
    Known,
    Failed,
}

/**
 * What became of one album in which a person gets access.
 *
 * @property previousRole what a changed role was before.
 */
data class AlbumInvitation(
    val albumId: String,
    val title: String,
    val state: InvitationState = InvitationState.Waiting,
    val problem: Problem? = null,
    val previousRole: Role? = null,
    val alias: String? = null,
) {
    val isOpen: Boolean get() = state == InvitationState.Waiting || state == InvitationState.Failed
}

/** @property refusal why no album would accept the person. Nothing was changed then. */
data class InvitationRun(val invitations: List<AlbumInvitation>, val refusal: Problem? = null)

/** The member with this email address, which is what the gallery knows people by. */
fun List<Member>.withEmail(email: String): Member? {
    val wanted = email.trim().lowercase(Locale.ROOT)
    return find { it.email.lowercase(Locale.ROOT) == wanted }
}

/**
 * Finds what a person is in each album now, or null in an album that does not know them yet. Albums whose people could
 * not be loaded are missing.
 */
suspend fun currentMembers(
    albums: List<NamedAlbum>,
    email: String,
    load: suspend (albumId: String) -> List<Member>,
): Map<String, Member?> = loadMembers(albums, load).albums.associate { (album, members) -> album.id to members.withEmail(email) }

/** Gives one person a role in each album that is still open, one after another. A failure does not stop the others. */
suspend fun inviteToAlbums(
    invitations: List<AlbumInvitation>,
    isStopped: () -> Boolean = { false },
    onProgress: (settled: Int) -> Unit = {},
    add: suspend (albumId: String) -> Member,
): InvitationRun {
    val results = invitations
        .map { if (it.isOpen) it.copy(state = InvitationState.Waiting, problem = null) else it }
        .toMutableList()
    var settled = 0
    for ((index, invitation) in results.toList().withIndex()) {
        if (!invitation.isOpen) continue
        if (isStopped()) break
        results[index] = try {
            val member = add(invitation.albumId)
            when (member.previousRole) {
                null -> invitation.copy(state = InvitationState.Added)
                member.role -> invitation.copy(state = InvitationState.Known)
                else -> invitation.copy(state = InvitationState.Changed, previousRole = member.previousRole)
            }
        } catch (e: GalleryException) {
            val failure = e.problem as? Problem.Failed
            when {
                failure?.code == ALREADY_MEMBER -> invitation.copy(state = InvitationState.Known)
                failure?.status == 400 && results.none { it.state == InvitationState.Added || it.state == InvitationState.Changed } ->
                    return InvitationRun(results, failure)
                else -> invitation.copy(state = InvitationState.Failed, problem = e.problem)
            }
        }
        onProgress(++settled)
    }
    return InvitationRun(results)
}
