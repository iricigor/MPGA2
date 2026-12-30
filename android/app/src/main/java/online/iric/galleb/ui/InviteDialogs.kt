package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumInvitation
import online.iric.galleb.gallery.EMAIL
import online.iric.galleb.gallery.InvitationState
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.MemberInput
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Role
import online.iric.galleb.ui.theme.palette

/**
 * Gives one person the same role in several albums: asks who and where, asks again before anything happens, shows the
 * progress and what became of each album.
 *
 * @param albums the albums whose people the user manages.
 * @param albumId is selected from the start.
 * @param ownEmail the address of the user, who has access already.
 */
@Composable
fun InviteDialogs(
    invitations: InvitationsController,
    albums: List<Album>,
    albumId: String,
    ownEmail: String?,
    isDemo: Boolean,
    onClose: () -> Unit,
) {
    val state by invitations.state.collectAsStateWithLifecycle()
    var email by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf(Role.Reader) }
    var chosenIds by rememberSaveable { mutableStateOf(arrayListOf(albumId)) }
    var isConfirming by rememberSaveable { mutableStateOf(false) }
    var error by rememberSaveable { mutableStateOf<Int?>(null) }
    val close = {
        invitations.close()
        onClose()
    }
    val current = state
    if (current != null && current.refusal == null) {
        if (current.isRunning) InviteProgress(current, invitations::stop) else InviteResult(current, invitations::retry, close)
        return
    }
    val chosen = albums.filter { it.id in chosenIds }
    val input = MemberInput(name.trim(), email.trim(), role)
    if (isConfirming && chosen.isNotEmpty()) {
        var known by remember { mutableStateOf<Map<String, Member?>?>(null) }
        LaunchedEffect(Unit) {
            val found = invitations.current(chosen.map { NamedAlbum(it.id, it.title) }, input.email)
            // The user may have signed in with another address than the one they were invited with.
            if (found.values.any { it?.isSelf == true }) {
                error = R.string.invite_email_own
                isConfirming = false
            } else {
                known = found
            }
        }
        InviteConfirmation(input, chosen, known, onBack = { isConfirming = false }) {
            // A refusal leads back to the form.
            isConfirming = false
            invitations.start(input, chosen.map { AlbumInvitation(it.id, it.title, alias = it.alias) })
        }
        return
    }
    QuestionDialog(
        stringResource(R.string.add_to_albums_title),
        stringResource(R.string.invite_continue),
        onConfirm = {
            error = when {
                !EMAIL.matches(input.email) -> R.string.invite_email_invalid
                input.email.equals(ownEmail, ignoreCase = true) -> R.string.invite_email_own
                else -> null
            }
            if (error == null) {
                invitations.close()
                isConfirming = true
            }
        },
        onClose = close,
        isReady = email.isNotBlank() && chosen.isNotEmpty(),
        isSafe = email.isBlank() && name.isBlank(),
    ) {
        val problem = error?.let { stringResource(it) } ?: current?.refusal?.text()
        problem?.let { MessageBox(it, palette.error, Modifier.announced()) }
        if (isDemo) Text(stringResource(R.string.demo_members_add_notice))
        MemberFields(email, { email = it }, name, { name = it }, role, { role = it })
        Column {
            Text(stringResource(R.string.invite_albums), fontWeight = FontWeight.SemiBold)
            WideCheckRow(pluralStringResource(R.plurals.invite_all, albums.size, albums.size), chosen.size == albums.size) { isOn ->
                chosenIds = if (isOn) ArrayList(albums.map { it.id }) else arrayListOf()
            }
            albums.forEach { album ->
                WideCheckRow(album.title, album.id in chosenIds) { isOn ->
                    chosenIds = ArrayList(if (isOn) chosenIds + album.id else chosenIds - album.id)
                }
            }
            MutedText(
                stringResource(R.string.invite_selected, chosen.size, pluralStringResource(R.plurals.album_count, albums.size, albums.size)),
                Modifier.announced(),
            )
        }
    }
}

/** @param known what the person is in each album now, or null while that is being checked. */
@Composable
private fun InviteConfirmation(
    input: MemberInput,
    albums: List<Album>,
    known: Map<String, Member?>?,
    onBack: () -> Unit,
    onConfirm: () -> Unit,
) = AlertDialog(
    onDismissRequest = onBack,
    title = { Text(pluralStringResource(R.plurals.invite_question, albums.size, albums.size)) },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val who = if (input.name.isEmpty()) input.email else stringResource(R.string.invite_name_and_email, input.name, input.email)
            Text(pluralStringResource(R.plurals.invite_who, albums.size, who, input.role.label()))
            albums.forEach { album ->
                Column {
                    Text(album.title, fontWeight = FontWeight.SemiBold)
                    val member = known?.get(album.id)
                    when {
                        known == null -> MutedText(stringResource(R.string.invite_checking))
                        album.id !in known -> MutedText(stringResource(R.string.invite_unchecked))
                        member == null -> MutedText(stringResource(R.string.invite_new))
                        member.role == input.role -> MutedText(stringResource(R.string.invite_same, input.role.label()))
                        else -> Text(stringResource(R.string.invite_changes, member.role.label(), input.role.label()))
                    }
                }
            }
            MutedText(input.role.meaning())
            MutedText(stringResource(R.string.invite_note))
        }
    },
    confirmButton = { Button(onConfirm, enabled = known != null) { Text(stringResource(R.string.give_access)) } },
    dismissButton = { TextButton(onBack) { Text(stringResource(R.string.invite_back)) } },
)

@Composable
private fun InviteProgress(state: InvitationsState, onStop: () -> Unit) = AlertDialog(
    // The dialog stays until every album is settled. The user can stop instead.
    onDismissRequest = {},
    title = { Text(stringResource(R.string.invite_running)) },
    text = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            LinearProgressIndicator(progress = { state.settled.toFloat() / state.total }, modifier = Modifier.fillMaxWidth())
            Text(stringResource(R.string.bulk_of, state.settled, pluralStringResource(R.plurals.album_count, state.total, state.total)))
        }
    },
    confirmButton = {
        TextButton(onStop, enabled = !state.isStopping) {
            Text(stringResource(if (state.isStopping) R.string.bulk_stopping else R.string.bulk_stop))
        }
    },
)

@Composable
private fun InviteResult(state: InvitationsState, onRetry: () -> Unit, onClose: () -> Unit) {
    val input = state.input
    val added = state.invitations.filter { it.state == InvitationState.Added }
    val isChanged = state.invitations.any { it.state == InvitationState.Changed }
    val left = state.invitations.count { it.isOpen }
    val isStopped = state.invitations.any { it.state == InvitationState.Waiting }
    AlertDialog(
        onDismissRequest = onClose,
        title = {
            Text(
                stringResource(
                    when {
                        isStopped -> R.string.bulk_stopped
                        left > 0 -> R.string.bulk_incomplete
                        added.isNotEmpty() -> if (isChanged) R.string.invite_updated else R.string.invite_done
                        isChanged -> R.string.invite_role_changed
                        else -> R.string.invite_unchanged
                    },
                ),
                Modifier.announced(),
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(input.name.ifEmpty { input.email })
                // What still needs attention comes first.
                state.invitations.sortedByDescending { it.isOpen }.forEach { invitation ->
                    Column {
                        Text(invitation.title, fontWeight = FontWeight.SemiBold)
                        MutedText(resultText(invitation, input.role))
                    }
                }
                if (added.isNotEmpty()) {
                    MutedText(stringResource(R.string.invite_send))
                    FlowRow {
                        InvitationButtons(added.map { it.title to GalleryLink(it.albumId, alias = it.alias) },
                            input.name.ifEmpty { null }, input.email)
                    }
                }
            }
        },
        confirmButton = {
            if (left > 0) {
                Button(onRetry) {
                    Text(pluralStringResource(if (isStopped) R.plurals.invite_continue_with else R.plurals.invite_retry, left, left))
                }
            } else {
                TextButton(onClose) { Text(stringResource(R.string.close)) }
            }
        },
        dismissButton = if (left > 0) ({ TextButton(onClose) { Text(stringResource(R.string.close)) } }) else null,
    )
}

@Composable
private fun resultText(invitation: AlbumInvitation, role: Role): String = when (invitation.state) {
    InvitationState.Added -> stringResource(R.string.invite_added, role.label())
    InvitationState.Changed -> stringResource(R.string.invite_changed, invitation.previousRole?.label().orEmpty(), role.label())
    InvitationState.Known -> stringResource(R.string.invite_known, role.label())
    InvitationState.Failed -> stringResource(R.string.invite_failed, invitation.problem?.text().orEmpty())
    InvitationState.Waiting -> stringResource(R.string.invite_waiting)
}
