package online.iric.galleb.ui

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
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.ui.theme.palette

@Composable
fun MutationMessage(mutations: Mutations) {
    val state by mutations.state.collectAsStateWithLifecycle()
    when {
        state.busy -> MutedText(stringResource(R.string.saving), Modifier.announced())
        state.problem != null -> MessageBox(state.problem!!.text(), palette.error, Modifier.announced())
        state.completed -> MessageBox(
            stringResource(if (state.cleanupPending) R.string.cleanup_pending else R.string.saved),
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

@Composable
fun ConfirmDeletion(
    title: String,
    mutations: Mutations,
    onClose: () -> Unit,
    isDemo: Boolean,
    onDelete: () -> Unit,
) {
    val state by mutations.state.collectAsStateWithLifecycle()
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(title) },
        text = {
            Column {
                Text(stringResource(if (isDemo) R.string.demo_delete_warning else R.string.delete_warning))
                MutationMessage(mutations)
            }
        },
        confirmButton = { Button(enabled = !state.busy, onClick = onDelete) { Text(stringResource(R.string.delete)) } },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
fun PhotoActions(model: AlbumViewModel, gallery: GalleryViewModel, album: Album, photo: Photo, onDeleted: () -> Unit) {
    var deleting by rememberSaveable(photo.id) { mutableStateOf(false) }
    val state by model.mutations.state.collectAsStateWithLifecycle()
    if (album.details?.role?.canEdit == true && photo.id != album.details.coverPhotoId) {
        TextButton(enabled = !state.busy, onClick = {
            model.mutations.run(onSuccess = { gallery.albums.reload() }) {
                gallery.api.setCover(album.id, photo.id)
                false
            }
        }) { Text(stringResource(R.string.set_cover)) }
    }
    if (photo.canDelete) {
        TextButton(enabled = !state.busy, onClick = { deleting = true }) { Text(stringResource(R.string.delete_photo)) }
    }
    state.problem?.let { Text(it.text(), color = palette.error.text, modifier = Modifier.announced()) }
    if (state.completed && state.cleanupPending) Text(stringResource(R.string.cleanup_pending), Modifier.announced())
    if (deleting) ConfirmDeletion(stringResource(R.string.delete_photo_named, photo.name), model.mutations, { deleting = false }, gallery.isDemo) {
        model.mutations.run(onSuccess = { deleting = false; onDeleted(); gallery.albums.reload() }) {
            gallery.api.deletePhoto(album.id, photo.id).cleanupPending
        }
    }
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
