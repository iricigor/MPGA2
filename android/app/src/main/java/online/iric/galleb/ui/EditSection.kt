package online.iric.galleb.ui

import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.ZipDocument
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.EDITED_SIDE
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.safeName
import online.iric.galleb.ui.theme.palette

private const val EDITED_TYPE = "image/webp"
private const val UNKNOWN_TYPE = "application/octet-stream"

/**
 * Tells that a [photo] is edited, and saves either version of it as a file.
 *
 * @param onRevert is null for users who may not edit it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun EditSection(gallery: GalleryViewModel, album: Album, photo: Photo, onRevert: (() -> Unit)?) {
    val saving = gallery.saver.state.collectAsStateWithLifecycle().value
    val name = safeName(photo.name)
    val edited = rememberSaving(gallery, album, photo, PhotoVariant.Preview, EDITED_TYPE, stringResource(R.string.edited_file, name.substringBeforeLast('.')))
    val original = rememberSaving(gallery, album, photo, PhotoVariant.Original, photo.contentType ?: UNKNOWN_TYPE, name)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Heading(stringResource(R.string.edited), 17.6.sp)
        MutedText(stringResource(R.string.edited_note))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val isFree = saving?.isRunning != true
            ActionButton(stringResource(R.string.edited_download), edited, enabled = isFree)
            ActionButton(stringResource(R.string.edited_download_original), original, enabled = isFree)
            if (onRevert != null) ActionButton(stringResource(R.string.revert), onRevert)
        }
        if (saving?.image?.photoId == photo.id) SavingMessage(saving)
        MutedText(stringResource(R.string.edited_limits, EDITED_SIDE))
    }
}

@Composable
private fun SavingMessage(saving: PhotoSaving) {
    val problem = saving.problem
    when {
        problem != null -> MessageBox(stringResource(R.string.edited_download_failed, problem.text()), palette.error, Modifier.announced())
        saving.isUnwritten -> MessageBox(stringResource(R.string.edited_write_failed), palette.error, Modifier.announced())
        saving.savedAs != null -> MutedText(stringResource(R.string.edited_downloaded, saving.savedAs), Modifier.announced())
        else -> MutedText(stringResource(R.string.edited_downloading), Modifier.announced())
    }
}

/** Returns what asks for a place and then saves one version of the [photo] there. */
@Composable
private fun rememberSaving(
    gallery: GalleryViewModel, album: Album, photo: Photo, variant: PhotoVariant, type: String, name: String,
): () -> Unit {
    val context = LocalContext.current
    val resources = LocalResources.current
    // Android may remove the app from memory while the user chooses.
    var place by rememberSaveable(photo.id) { mutableStateOf<String?>(null) }
    val choosePlace = rememberLauncherForActivityResult(CreateDocument(type)) { place = it?.toString() }
    LaunchedEffect(place) {
        val address = place?.toUri() ?: return@LaunchedEffect
        place = null
        gallery.saver.start(photo.image(album.id, variant), ZipDocument(context.contentResolver, address, name))
    }
    return {
        try {
            choosePlace.launch(name)
        } catch (_: ActivityNotFoundException) {
            context.tell(resources.getString(R.string.download_choose_failed))
        }
    }
}

/** Asks before everybody sees the original of a [photo] again. */
@Composable
fun RevertDialog(model: AlbumViewModel, gallery: GalleryViewModel, photo: Photo, onClose: () -> Unit) {
    val mutations = model.mutations
    val state by mutations.state.collectAsStateWithLifecycle()
    val opened = rememberSaveable { photo.editVersion ?: 0 }
    var version by rememberSaveable { mutableIntStateOf(opened) }
    val theirs = (state.problem as? Problem.PhotoEdited)?.latest
    LaunchedEffect(theirs) { if (theirs != null) version = theirs.editVersion ?: 0 }

    fun close() {
        if (version != opened) model.page.reload()
        onClose()
    }
    AlertDialog(
        onDismissRequest = { if (!state.busy) close() },
        title = { Text(stringResource(R.string.revert_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.revert_text, photo.name))
                if (theirs != null) MessageBox(stringResource(R.string.photo_edited_revert), palette.error, Modifier.announced())
                else MutationMessage(mutations)
            }
        },
        confirmButton = {
            Button(
                enabled = !state.busy,
                onClick = {
                    mutations.run(onSuccess = { model.editedPhotoId = photo.id; gallery.albums.reload() }) {
                        model.edit(photo.id, null, version)
                        false
                    }
                },
            ) { Text(stringResource(R.string.revert)) }
        },
        dismissButton = { TextButton(enabled = !state.busy, onClick = ::close) { Text(stringResource(R.string.cancel)) } },
    )
}
