package online.iric.galleb.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.PhotoPlace
import online.iric.galleb.gallery.Problem
import online.iric.galleb.ui.theme.palette

@Composable
fun LinkButtons(link: GalleryLink, more: @Composable () -> Unit = {}) {
    val context = LocalContext.current
    FlowRow(Modifier.padding(bottom = 8.dp)) {
        LinkButton(stringResource(R.string.copy_link), { context.copyLink(link) })
        LinkButton(stringResource(R.string.share_link), { context.shareLink(link) })
        more()
    }
}

/** The same for the menu of the photo viewer. */
@Composable
fun LinkMenuActions(link: GalleryLink, close: () -> Unit) {
    val context = LocalContext.current
    MenuAction(stringResource(R.string.copy_link)) {
        close()
        context.copyLink(link)
    }
    MenuAction(stringResource(R.string.share_link)) {
        close()
        context.shareLink(link)
    }
}

private fun Context.copyLink(link: GalleryLink) =
    copy(link.address, getString(if (link.isDemo) R.string.link_copied_demo else R.string.link_copied))

private fun Context.shareLink(link: GalleryLink) = share(link.address, link.isDemo)

/** @param done tells the user what was copied. */
internal fun Context.copy(text: String, done: String) {
    val clipboard = getSystemService(ClipboardManager::class.java)
    clipboard.setPrimaryClip(ClipData.newPlainText(getString(R.string.app_name), text))
    tell(done)
}

/** @param isDemo whether the [text] has a link into the demo. */
internal fun Context.share(text: String, isDemo: Boolean) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    try {
        startActivity(Intent.createChooser(send, null))
        if (isDemo) tell(getString(R.string.link_shared_demo))
    } catch (_: ActivityNotFoundException) {
        tell(getString(R.string.no_link_app))
    }
}

internal fun Context.tell(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

/** Tells a signed-out user why the link that they opened is not on the screen yet. */
@Composable
fun LinkNote(link: GalleryLink, modifier: Modifier = Modifier) {
    val text = when {
        link.isDemo -> R.string.link_demo
        link.photoId != null -> R.string.link_sign_in_photo
        else -> R.string.link_sign_in_album
    }
    MessageBox(stringResource(text), palette.warning, modifier.announced())
}

/** For a link that leads into the demo from an account, or out of the open demo. */
@Composable
fun LinkElsewhereDialog(link: GalleryLink, onForget: () -> Unit, onLeaveDemo: () -> Unit) {
    if (link.isDemo) {
        AlertDialog(
            onDismissRequest = onForget,
            text = { Text(stringResource(R.string.link_demo)) },
            confirmButton = { Button(onForget) { Text(stringResource(android.R.string.ok)) } },
        )
    } else {
        AlertDialog(
            onDismissRequest = onForget,
            title = { Text(stringResource(R.string.leave_demo_title)) },
            text = { Text(stringResource(R.string.leave_demo)) },
            confirmButton = { Button(onLeaveDemo) { Text(stringResource(R.string.log_out)) } },
            dismissButton = { TextButton(onForget) { Text(stringResource(R.string.stay_in_demo)) } },
        )
    }
}

/** Stands in for an album that is gone, or that never existed. */
@Composable
fun MissingAlbum(header: Header, isDemo: Boolean, onRefresh: () -> Job, onAlbums: () -> Unit) {
    val text = stringResource(if (isDemo) R.string.link_demo else R.string.album_missing)
    MissingPage(header, stringResource(R.string.album_missing_title), text, onRefresh, onAlbums) {}
}

/** Where a photo went; the values are null when the user is not a member there. */
private data class Move(val to: PhotoPlace?, val albumTitle: String?)

private suspend fun GallerySource.findMove(albumId: String, photoId: String): Move? {
    try {
        photo(albumId, photoId)
        return null
    } catch (e: GalleryException) {
        val problem = e.problem
        if (problem !is Problem.Failed || !problem.isMoved) return null
        val to = problem.movedTo ?: return Move(null, null)
        return try {
            Move(to, album(to.albumId).title)
        } catch (_: GalleryException) {
            Move(null, null)
        }
    }
}

/**
 * Stands in for a photo that is not, or no longer, in the [album] that a link names.
 *
 * @param onPhoto opens the photo in the album that it was moved to.
 */
@Composable
fun MissingPhoto(
    source: GallerySource,
    header: Header,
    album: Album,
    photoId: String,
    onRefresh: () -> Job,
    onPhoto: (PhotoPlace) -> Unit,
    onAlbums: () -> Unit,
    onAlbum: () -> Unit,
) {
    var move by remember(photoId) { mutableStateOf<Move?>(null) }
    LaunchedEffect(source, album.id, photoId) { move = source.findMove(album.id, photoId) }
    val to = move?.to
    val title = stringResource(if (move == null) R.string.photo_missing_title else R.string.photo_moved_title)
    val text = when {
        move == null -> stringResource(R.string.photo_missing, album.title)
        to == null -> stringResource(R.string.photo_moved_away, album.title)
        else -> stringResource(R.string.photo_moved_to, move?.albumTitle.orEmpty())
    }
    MissingPage(header, title, text, onRefresh, onAlbums) {
        if (to != null) ActionButton(stringResource(R.string.open_the_photo), { onPhoto(to) }, isPrimary = true)
        ActionButton(stringResource(R.string.open_the_album), onAlbum, isPrimary = to == null)
    }
}

@Composable
private fun MissingPage(
    header: Header,
    title: String,
    text: String,
    onRefresh: () -> Job,
    onAlbums: () -> Unit,
    action: @Composable () -> Unit,
) {
    GalleryPage(
        onRefresh,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.all_albums), onAlbums)
            EmptyState(text, title, action)
        },
    )
}
