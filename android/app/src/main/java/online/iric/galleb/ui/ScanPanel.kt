package online.iric.galleb.ui

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.FaceScanService
import online.iric.galleb.R
import online.iric.galleb.gallery.Problem
import online.iric.galleb.recognition.FaceScan
import online.iric.galleb.recognition.FaceScans
import online.iric.galleb.recognition.ScanProblem
import online.iric.galleb.recognition.ScanResult
import online.iric.galleb.recognition.ScanStep
import online.iric.galleb.ui.theme.palette

/** What the scan is doing, for which some texts need the title of the album. */
@get:StringRes
val ScanStep.heading: Int
    get() = when (this) {
        ScanStep.Looking, is ScanStep.Asking, is ScanStep.Preparing -> R.string.scan_title
        is ScanStep.Scanning -> if (isPaused) R.string.scan_paused else R.string.scan_title
        is ScanStep.Interrupted -> R.string.scan_interrupted
        ScanStep.UpToDate -> R.string.scan_nothing_new
        is ScanStep.Finished -> if (result.scanned > 0) R.string.scan_done else R.string.scan_nothing
        is ScanStep.Refused -> R.string.scan_stopped
        is ScanStep.Failed -> if (problem == ScanProblem.NoRuntime) R.string.scan_impossible else R.string.scan_stopped
    }

/** Without those that could not be scanned. */
private val ScanResult.scanned get() = photos - unreadable - failed - gone

/** The text below the [heading]. */
fun ScanStep.text(resources: Resources): String {
    fun photos(count: Int) = resources.getQuantityString(R.plurals.photos, count, count)
    fun faces(count: Int) = resources.getQuantityString(R.plurals.faces, count, count)
    return when (this) {
        ScanStep.Looking -> resources.getString(R.string.scan_looking)
        is ScanStep.Asking -> resources.getQuantityString(R.plurals.scan_question, photos, photos)
        is ScanStep.Preparing ->
            if (received in 1..<download) resources.getString(R.string.scan_downloading, fileSize(received), fileSize(download))
            else resources.getString(R.string.scan_preparing)
        is ScanStep.Scanning -> resources.getString(R.string.scan_progress, result.photos, photos(total), faces(result.faces))
        is ScanStep.Interrupted ->
            if (problem == Problem.Offline) resources.getString(R.string.scan_interrupted_offline)
            else resources.getString(R.string.scan_interrupted_text, problem.text(resources))
        ScanStep.UpToDate -> resources.getString(R.string.scan_nothing_new_text)
        is ScanStep.Finished -> listOfNotNull(
            if (result.scanned > 0) resources.getString(R.string.scan_result, faces(result.faces), photos(result.scanned)) else null,
            if (result.gone > 0) resources.getQuantityString(R.plurals.scan_gone, result.gone, result.gone) else null,
            if (result.unreadable > 0) resources.getQuantityString(R.plurals.scan_unreadable, result.unreadable, result.unreadable) else null,
            if (result.failed > 0) resources.getQuantityString(R.plurals.scan_failed, result.failed, result.failed) else null,
        ).joinToString(" ")
        is ScanStep.Refused -> problem.text(resources)
        is ScanStep.Failed -> listOfNotNull(
            problem.text?.let(resources::getString),
            if (problem.isUnsuitable) resources.getString(R.string.scan_by_hand) else null,
        ).joinToString(" ")
    }
}

@get:StringRes
private val ScanProblem.text: Int?
    get() = when (this) {
        ScanProblem.NoRuntime -> null
        ScanProblem.NotStarted -> R.string.scan_not_started
        ScanProblem.DifferentResults -> R.string.scan_different
        ScanProblem.Offline -> R.string.scan_offline
        ScanProblem.FilesUnavailable -> R.string.scan_files_unavailable
        ScanProblem.FilesUnexpected -> R.string.scan_files_unexpected
        ScanProblem.NoSpace -> R.string.scan_no_space
    }

/** How much is done, and of how much. The second number is 0 while nobody knows it. */
fun ScanStep.progress(): Pair<Int, Int> = when (this) {
    is ScanStep.Preparing -> if (received in 1..<download) received.toInt() to download.toInt() else 0 to 0
    is ScanStep.Scanning -> result.photos to total
    is ScanStep.Interrupted -> result.photos to total
    else -> 0 to 0
}

/** Shows a scan that is running, and lets the user pause or cancel it. */
@Composable
fun ScanCard(scan: FaceScan, scans: FaceScans, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val step = scan.step
    val (done, total) = step.progress()
    val shape = RoundedCornerShape(8.dp)
    Column(
        modifier.fillMaxWidth().border(1.dp, palette.border, shape).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(stringResource(step.heading, scan.album.title), Modifier.announced(), fontWeight = FontWeight.SemiBold)
        if (total > 0) LinearProgressIndicator(progress = { done.toFloat() / total }, Modifier.fillMaxWidth())
        else LinearProgressIndicator(Modifier.fillMaxWidth())
        MutedText(step.text(resources))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (scan.isWaiting) ActionButton(stringResource(R.string.scan_continue), scans::resume, isPrimary = true)
            else if (step is ScanStep.Scanning) ActionButton(stringResource(R.string.scan_pause), scans::pause)
            QuietButton(stringResource(R.string.scan_cancel), {
                scans.clear()
                context.tell(resources.getString(R.string.scan_cancelled))
            })
        }
    }
}

/** Asks before anything is downloaded, keeps the scan running outside of the app, and later says how it ended. */
@Composable
fun ScanDialogs(gallery: GalleryViewModel) {
    val scans = gallery.scans
    val context = LocalContext.current
    val state by scans.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(scans) {
        scans.isWatched = true
        FaceScanService.forgetResult(context)
        onStopOrDispose { scans.isWatched = false }
    }
    val scan = state?.takeIf { it.source === gallery.api } ?: return
    val step = scan.step
    val askToNotify = rememberNotificationRequest()
    // Android may have ended the service during a pause.
    val isWorking = scan.isRunning && !scan.isWaiting && step != ScanStep.Looking
    LaunchedEffect(isWorking) {
        if (!isWorking) return@LaunchedEffect
        FaceScanService.start(context)
        askToNotify()
    }
    if (step is ScanStep.Asking) DownloadQuestion(step, onConfirm = scans::confirm, onClose = scans::clear)
    if (step is ScanStep.End) {
        AlertDialog(
            onDismissRequest = scans::clear,
            title = { Text(stringResource(step.heading)) },
            text = { Text(step.text(LocalResources.current), Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton(scans::clear) { Text(stringResource(R.string.close)) } },
        )
    }
}

@Composable
private fun DownloadQuestion(step: ScanStep.Asking, onConfirm: () -> Unit, onClose: () -> Unit) {
    val size = fileSize(step.download)
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(pluralStringResource(R.plurals.scan_question, step.photos, step.photos)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.scan_download, size))
                Text(stringResource(R.string.scan_privacy))
                MutedText(stringResource(R.string.scan_background))
            }
        },
        confirmButton = { Button(onConfirm) { Text(stringResource(R.string.scan_confirm, size)) } },
        dismissButton = { TextButton(onClose) { Text(stringResource(R.string.cancel)) } },
    )
}
