package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import online.iric.galleb.gallery.Match
import online.iric.galleb.gallery.UploadItem
import online.iric.galleb.gallery.UploadReview
import online.iric.galleb.gallery.uploadReviews
import online.iric.galleb.R


/**
 * Asks what to do with chosen files that are exact copies: when somebody asks for it, and by itself on the page of their
 * album as soon as nothing else is uploaded to it.
 *
 * @param albumId the album of this page, or null on a page of all albums.
 */
@Composable
fun UploadReviews(gallery: GalleryViewModel, albumId: String?) {
    val items by gallery.uploads.items.collectAsStateWithLifecycle()
    val reviews = remember(items) { uploadReviews(items) }
    val review = reviews.find { it.albumId == gallery.reviewing } ?: reviews.find { it.albumId == albumId && it.isAlbumDone }
    if (review != null) key(review.albumId) {
        val isOnlyFile = review.duplicates.size == 1 && items.count { it.batch == review.duplicates.first().batch } == 1
        DuplicateDialog(review, isOnlyFile, gallery)
    }
    DisposableEffect(gallery) {
        onDispose { gallery.uploads.forgetReview() }
    }
}

@Composable
private fun DuplicateDialog(review: UploadReview, isOnlyFile: Boolean, gallery: GalleryViewModel) {
    val ids = review.duplicates.map(UploadItem::id)
    val count = ids.size
    val inBin = review.duplicates.count { it.binned != null }
    var isRestoring by rememberSaveable { mutableStateOf(true) }
    val skip = { restore: Boolean ->
        gallery.reviewing = null
        gallery.uploads.skip(ids, restore)
    }
    AlertDialog(
        onDismissRequest = { skip(false) },
        // A touch beside the dialog should not decide anything.
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text(pluralStringResource(R.plurals.duplicates_question, count)) },
        text = {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                item {
                    Text(
                        if (isOnlyFile) stringResource(R.string.duplicates_only_file, review.albumTitle)
                        else pluralStringResource(R.plurals.duplicates_among_files, count, count, review.albumTitle),
                    )
                }
                if (inBin > 0) item {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(isRestoring, role = Role.Checkbox) { isRestoring = it },
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(isRestoring, onCheckedChange = null)
                        Text(pluralStringResource(R.plurals.duplicates_restore, inBin, inBin))
                    }
                }
                items(review.duplicates, key = UploadItem::id) { item ->
                    val name = item.name ?: stringResource(R.string.upload_unnamed, item.index + 1)
                    Column {
                        Text(name, fontWeight = FontWeight.SemiBold)
                        item.match?.let { MutedText(it.text(name)) }
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { skip(inBin > 0 && isRestoring) }) { Text(pluralStringResource(R.plurals.duplicates_skip, count)) }
        },
        dismissButton = {
            TextButton(onClick = { skip(false) }) { Text(stringResource(R.string.cancel)) }
            TextButton(onClick = {
                gallery.reviewing = null
                gallery.uploads.uploadAnyway(ids)
            }) { Text(stringResource(R.string.duplicates_upload)) }
        },
    )
}

/** @param file the name of the chosen file. */
@Composable
internal fun Match.text(file: String): String = when (this) {
    is Match.Chosen ->
        if (name == file) stringResource(R.string.duplicate_chosen_twice) else stringResource(R.string.duplicate_chosen, name)
    is Match.Existing -> when {
        photo.inBin && photo.name == file -> stringResource(R.string.duplicate_in_bin)
        photo.inBin -> stringResource(R.string.duplicate_in_bin_as, photo.name)
        photo.name == file -> stringResource(R.string.duplicate_in_album)
        else -> stringResource(R.string.duplicate_in_album_as, photo.name)
    }
}
