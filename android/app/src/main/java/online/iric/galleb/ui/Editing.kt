package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumInput
import online.iric.galleb.gallery.MemberInput
import online.iric.galleb.gallery.Role
import online.iric.galleb.ui.theme.palette

@Composable
fun MutationMessage(mutations: Mutations) {
    val state by mutations.state.collectAsStateWithLifecycle()
    when {
        state.busy -> MutedText(stringResource(R.string.saving), Modifier.announced())
        state.problem != null -> MessageBox(state.problem!!.text(), palette.error, Modifier.announced())
        state.completed -> MessageBox(
            if (state.cleanupPending) stringResource(R.string.cleanup_pending) else state.message ?: stringResource(R.string.saved),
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

@Composable
fun MemberEditor(
    mutations: Mutations,
    isDemo: Boolean,
    onClose: () -> Unit,
    onSave: (MemberInput, () -> Unit) -> Unit,
) {
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf(Role.Reader) }
    val state by mutations.state.collectAsStateWithLifecycle()
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(R.string.add_member)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(if (isDemo) R.string.demo_members_add_notice else R.string.members_add_notice))
                OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.profile_name)) }, enabled = !state.busy)
                OutlinedTextField(email, { email = it }, label = { Text(stringResource(R.string.profile_email)) }, enabled = !state.busy)
                ChoiceField(
                    stringResource(R.string.member_role),
                    Role.entries.reversed().map { Option(it, it.label()) },
                    role,
                    onSelect = { role = it },
                    enabled = !state.busy,
                )
                MutedText(role.meaning())
                MutationMessage(mutations)
            }
        },
        confirmButton = {
            Button(enabled = !state.busy && name.isNotBlank() && email.isNotBlank(), onClick = { onSave(MemberInput(name, email, role), onClose) }) {
                Text(stringResource(R.string.give_access))
            }
        },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}
