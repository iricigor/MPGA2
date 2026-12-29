package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumInput
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.MemberInput
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.withEmail
import online.iric.galleb.ui.theme.palette

@Composable
fun MutationMessage(mutations: Mutations) {
    val state by mutations.state.collectAsStateWithLifecycle()
    when {
        state.busy -> MutedText(stringResource(R.string.saving), Modifier.announced())
        state.problem != null -> MessageBox(state.problem!!.text(), palette.error, Modifier.announced())
        state.completed -> MessageBox(
            state.message ?: stringResource(if (state.cleanupPending) R.string.cleanup_pending else R.string.saved),
            palette.warning, Modifier.announced(),
        )
    }
}

@Composable
fun AlbumEditor(album: Album?, mutations: Mutations, onClose: () -> Unit, onSave: (AlbumInput, () -> Unit) -> Unit) {
    var title by rememberSaveable { mutableStateOf(album?.title.orEmpty()) }
    var description by rememberSaveable { mutableStateOf(album?.details?.description.orEmpty()) }
    var location by rememberSaveable { mutableStateOf(album?.details?.location.orEmpty()) }
    var date by rememberSaveable { mutableStateOf(album?.details?.date?.toString().orEmpty()) }
    val state by mutations.state.collectAsStateWithLifecycle()
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(if (album == null) R.string.create_album else R.string.edit_album)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(title, { title = it }, label = { Text(stringResource(R.string.album_title)) }, enabled = !state.busy)
                OutlinedTextField(description, { description = it }, label = { Text(stringResource(R.string.description)) }, enabled = !state.busy)
                OutlinedTextField(location, { location = it }, label = { Text(stringResource(R.string.location)) }, enabled = !state.busy)
                OutlinedTextField(date, { date = it }, label = { Text(stringResource(R.string.album_date)) }, enabled = !state.busy)
                MutationMessage(mutations)
            }
        },
        confirmButton = {
            Button(enabled = !state.busy && title.isNotBlank(), onClick = { onSave(AlbumInput(title, description, location, date), onClose) }) {
                Text(stringResource(R.string.save))
            }
        },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}

/**
 * @param text tells more than the [title].
 * @param isPermanent whether nothing can bring back what is deleted.
 * @param confirm and [dismiss] name the choices.
 */
@Composable
fun ConfirmDeletion(
    title: String,
    mutations: Mutations,
    onClose: () -> Unit,
    isDemo: Boolean,
    text: String? = null,
    isPermanent: Boolean = true,
    @StringRes confirm: Int = R.string.delete,
    @StringRes dismiss: Int = R.string.cancel,
    onDelete: () -> Unit,
) {
    val state by mutations.state.collectAsStateWithLifecycle()
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                text?.let { Text(it) }
                if (isPermanent) Text(stringResource(if (isDemo) R.string.demo_delete_warning else R.string.delete_warning))
                MutationMessage(mutations)
            }
        },
        confirmButton = { Button(enabled = !state.busy, onClick = onDelete) { Text(stringResource(confirm)) } },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(dismiss)) } },
    )
}

/**
 * Asks who gets access to an album, and asks again before somebody who already has access gets another role.
 *
 * @param members the people of the album as far as they are known.
 */
@Composable
fun MemberEditor(
    mutations: Mutations,
    albumTitle: String,
    members: List<Member>,
    isDemo: Boolean,
    onClose: () -> Unit,
    onSave: (MemberInput, () -> Unit) -> Unit,
) {
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf(Role.Reader) }
    var isConfirming by rememberSaveable { mutableStateOf(false) }
    val state by mutations.state.collectAsStateWithLifecycle()
    val changing = members.withEmail(email)?.takeIf { !it.isSelf && it.role != role }
    val save = { onSave(MemberInput(name, email, role), onClose) }
    if (isConfirming && changing != null) {
        RoleChangeQuestion(changing, role, albumTitle, onClose = { isConfirming = false }) {
            isConfirming = false
            save()
        }
        return
    }
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(R.string.add_member)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(if (isDemo) R.string.demo_members_add_notice else R.string.members_add_notice))
                MemberFields(email, { email = it }, name, { name = it }, role, { role = it }, enabled = !state.busy)
                MutationMessage(mutations)
            }
        },
        confirmButton = {
            Button(enabled = !state.busy && email.isNotBlank(), onClick = { if (changing == null) save() else isConfirming = true }) {
                Text(stringResource(R.string.give_access))
            }
        },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun RoleChangeQuestion(member: Member, role: Role, albumTitle: String, onClose: () -> Unit, onConfirm: () -> Unit) = AlertDialog(
    onDismissRequest = onClose,
    title = { Text(stringResource(R.string.member_role_question, member.name)) },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.member_role_known, member.name, albumTitle, member.role.label(), role.label()))
            MutedText(role.meaning())
        }
    },
    confirmButton = { Button(onConfirm) { Text(stringResource(R.string.member_role_change)) } },
    dismissButton = { TextButton(onClose) { Text(stringResource(R.string.cancel)) } },
)

/** Who gets access, and what they can do with it. */
@Composable
fun MemberFields(
    email: String,
    onEmail: (String) -> Unit,
    name: String,
    onName: (String) -> Unit,
    role: Role,
    onRole: (Role) -> Unit,
    enabled: Boolean = true,
) {
    OutlinedTextField(
        email, onEmail, label = { Text(stringResource(R.string.profile_email)) }, enabled = enabled, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
    )
    OutlinedTextField(
        name, onName, label = { Text(stringResource(R.string.member_name)) }, enabled = enabled, singleLine = true,
    )
    ChoiceField(stringResource(R.string.member_role), Role.entries.reversed().map { Option(it, it.label()) }, role, onRole, enabled = enabled)
    MutedText(role.meaning())
}
