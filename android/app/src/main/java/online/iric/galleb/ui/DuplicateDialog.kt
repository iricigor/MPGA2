package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Match
import online.iric.galleb.gallery.UploadCheck
import online.iric.galleb.gallery.UploadCheckState
import online.iric.galleb.ui.theme.palette

/** Asks what to do with chosen files that are identical to a photo or to each other. */
@Composable
fun DuplicateDialog(check: UploadCheck) {
    val state by check.state.collectAsStateWithLifecycle()
    val asked = state as? UploadCheckState.Asking ?: return
    val duplicates = asked.duplicates
    val binned = asked.binned.size
    var isRestoring by rememberSaveable { mutableStateOf(true) }
    AlertDialog(
        onDismissRequest = check::cancel,
        // A touch beside the dialog would lose the choice of the photos.
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text(pluralStringResource(R.plurals.duplicates_question, duplicates.size)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    if (asked.files.size == 1) {
                        stringResource(R.string.duplicates_only_file, asked.album.title)
                    } else {
                        pluralStringResource(
                            R.plurals.duplicates_among_files,
                            duplicates.size, duplicates.size, asked.files.size, asked.album.title,
                        )
                    },
                )
                duplicates.forEach { (name, match) ->
                    Column {
                        Text(name, fontWeight = FontWeight.SemiBold)
                        MutedText(match.text(name))
                    }
                }
                if (binned > 0) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .toggleable(isRestoring, role = Role.Checkbox) { isRestoring = it },
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(isRestoring, onCheckedChange = null)
                        Text(pluralStringResource(R.plurals.duplicates_restore, binned, binned))
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { check.skip(restore = isRestoring) }) {
                Text(pluralStringResource(R.plurals.duplicates_skip, duplicates.size))
            }
        },
        dismissButton = {
            TextButton(onClick = check::cancel) { Text(stringResource(R.string.cancel)) }
            TextButton(onClick = check::uploadAll) { Text(stringResource(R.string.duplicates_upload)) }
        },
    )
}

@Composable
private fun Match.text(file: String): String = when (this) {
    is Match.Chosen ->
        if (name == file) stringResource(R.string.duplicate_chosen_twice) else stringResource(R.string.duplicate_chosen, name)
    is Match.Existing -> when {
        photo.inBin && photo.name == file -> stringResource(R.string.duplicate_in_bin)
        photo.inBin -> stringResource(R.string.duplicate_in_bin_as, photo.name)
        photo.name == file -> stringResource(R.string.duplicate_in_album)
        else -> stringResource(R.string.duplicate_in_album_as, photo.name)
    }
}

/** Tells the album that its chosen files are being compared, or what became of the duplicates. */
@Composable
fun UploadCheckMessage(check: UploadCheck, albumId: String) {
    val state by check.state.collectAsStateWithLifecycle()
    DisposableEffect(check) { onDispose { check.dismiss() } }
    val margin = Modifier.padding(vertical = 8.dp).announced()
    when (val current = state) {
        is UploadCheckState.Checking ->
            if (current.albumId == albumId) MutedText(stringResource(R.string.duplicates_checking), margin)
        is UploadCheckState.Done -> if (current.albumId == albumId) {
            val messages = current.restored.map { stringResource(R.string.duplicate_restored, it) } +
                current.problems.map { (name, problem) -> stringResource(R.string.photo_not_restored, name, problem.text()) } +
                listOfNotNull(
                    current.skipped.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.duplicates_skipped, it, it) },
                )
            MessageBox(messages.joinToString(" "), if (current.problems.isEmpty()) palette.warning else palette.error, margin)
        }
        else -> Unit
    }
}
