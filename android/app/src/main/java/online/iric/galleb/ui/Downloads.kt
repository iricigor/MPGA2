package online.iric.galleb.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.DownloadService
import online.iric.galleb.R
import online.iric.galleb.ZipDocument
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDownload
import online.iric.galleb.gallery.DownloadOutcome
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.safeName

/** The heading of a download that is running. */
@get:StringRes
val AlbumDownload.title: Int get() = if (isPreparing) R.string.download_preparing else R.string.download_title

/** The heading that tells how a download ended. */
@get:StringRes
val DownloadOutcome.heading: Int
    get() = when {
        this !is DownloadOutcome.Finished || result.saved == 0 -> R.string.download_nothing
        result.failed.isEmpty() && result.gone == 0 -> R.string.download_done
        else -> R.string.download_partly
    }

/**
 * Returns what asks the user for a place and then downloads the [photos] there.
 *
 * @param photos null while they are loading, also after Android removed the app from memory while the user chose.
 */
@Composable
fun rememberDownload(
    gallery: GalleryViewModel, album: Album?, photos: List<Photo>?, onStarted: () -> Unit = {},
): (isWholeAlbum: Boolean) -> Unit {
    val context = LocalContext.current
    val resources = LocalResources.current
    val downloads = gallery.downloads
    var name by rememberSaveable { mutableStateOf("") }
    var place by rememberSaveable { mutableStateOf<String?>(null) }
    val askToNotify = rememberNotificationRequest()
    val choosePlace = rememberLauncherForActivityResult(CreateDocument("application/zip")) { place = it?.toString() }
    LaunchedEffect(place, album, photos) {
        val address = place?.toUri()
        if (address == null || photos == null) return@LaunchedEffect
        place = null
        val target = ZipDocument(context.contentResolver, address, name)
        if (album == null || !downloads.start(gallery.api, album, photos, target)) {
            downloads.discard(target)
            downloads.show()
            return@LaunchedEffect
        }
        DownloadService.start(context)
        onStarted()
        askToNotify()
    }
    return { isWholeAlbum ->
        if (downloads.isRunning) {
            downloads.show()
        } else if (album != null && photos != null) {
            val title = safeName(album.title, "album")
            val count = resources.getQuantityString(R.plurals.photos, photos.size, photos.size)
            name = (if (isWholeAlbum) title else resources.getString(R.string.download_file_photos, title, count)) + ".zip"
            try {
                choosePlace.launch(name)
            } catch (_: ActivityNotFoundException) {
                context.tell(resources.getString(R.string.download_choose_failed))
            }
        }
    }
}

/** Returns what asks for the permission to show the progress of long work outside of the app. */
@Composable
fun rememberNotificationRequest(): () -> Unit {
    val context = LocalContext.current
    val activity = LocalActivity.current
    val request = rememberLauncherForActivityResult(RequestPermission()) {}
    return {
        // Everything works without notifications, so the user is not asked again after a no.
        if (Build.VERSION.SDK_INT >= 33 && !DownloadService.canNotify(context) &&
            activity?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == false
        ) {
            request.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

/** Shows the download that is running, and later how it ended. */
@Composable
fun DownloadDialog(gallery: GalleryViewModel) {
    val downloads = gallery.downloads
    val context = LocalContext.current
    val state by downloads.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(downloads) {
        downloads.isWatched = true
        DownloadService.forgetResult(context)
        onStopOrDispose { downloads.isWatched = false }
    }
    val download = state?.takeIf { it.source === gallery.api }
    val outcome = download?.outcome
    val downloadRest = rememberDownload(gallery, download?.album, outcome?.left.orEmpty())
    when {
        download == null || download.isHidden -> Unit
        outcome == null -> Progress(download, onHide = { downloads.hide() }, onCancel = downloads::clear)
        else -> Outcome(outcome, onRest = { downloadRest(false) }, onClose = downloads::clear)
    }
}

@Composable
private fun Progress(download: AlbumDownload, onHide: () -> Unit, onCancel: () -> Unit) {
    val (done, total, bytes, totalBytes) = download.progress
    AlertDialog(
        onDismissRequest = onHide,
        title = { Text(stringResource(download.title, download.album.title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                if (download.isPreparing) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                } else {
                    LinearProgressIndicator(
                        progress = { if (totalBytes != null) bytes.toFloat() / totalBytes else done.toFloat() / total },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        if (totalBytes == null) stringResource(R.string.download_progress, done, photoCount(total), fileSize(bytes))
                        else stringResource(
                            R.string.download_progress_of, done, photoCount(total), fileSize(bytes), fileSize(totalBytes),
                        ),
                    )
                }
                MutedText(stringResource(R.string.download_background_note))
            }
        },
        confirmButton = { TextButton(onHide) { Text(stringResource(R.string.download_hide)) } },
        dismissButton = { TextButton(onCancel) { Text(stringResource(R.string.download_cancel)) } },
    )
}

@Composable
private fun Outcome(outcome: DownloadOutcome, onRest: () -> Unit, onClose: () -> Unit) {
    val left = outcome.left.size
    val saved = (outcome as? DownloadOutcome.Finished)?.result?.saved ?: 0
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(outcome.heading)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                when (outcome) {
                    is DownloadOutcome.NotWritten -> Text(stringResource(R.string.download_write_failed))
                    is DownloadOutcome.Finished -> {
                        val gone = outcome.result.gone
                        val problem = outcome.result.problem?.text()
                        if (saved > 0) Text(pluralStringResource(R.plurals.download_saved, saved, saved, outcome.fileName))
                        if (gone > 0) Text(pluralStringResource(R.plurals.download_gone, gone, gone))
                        if (left > 0) {
                            Text(
                                if (problem == null) pluralStringResource(R.plurals.download_failed, left, left)
                                else pluralStringResource(R.plurals.download_failed_reason, left, left, problem),
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (left == 0) {
                TextButton(onClose) { Text(stringResource(R.string.close)) }
            } else {
                Button(onRest) {
                    Text(if (saved == 0) stringResource(R.string.retry) else pluralStringResource(R.plurals.download_rest, left, left))
                }
            }
        },
        dismissButton = if (left == 0) null else ({ TextButton(onClose) { Text(stringResource(R.string.close)) } }),
    )
}
