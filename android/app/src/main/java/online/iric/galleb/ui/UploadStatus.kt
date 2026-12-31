package online.iric.galleb.ui

import android.content.res.Resources
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import androidx.annotation.StringRes
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.util.Locale
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.gallery.MOST_RETRIES
import online.iric.galleb.gallery.ReviewResult
import online.iric.galleb.gallery.UploadItem
import online.iric.galleb.gallery.UploadNews
import online.iric.galleb.gallery.UploadProgress
import online.iric.galleb.gallery.UploadStage
import online.iric.galleb.gallery.uploadReviews
import online.iric.galleb.ui.theme.palette

/** What is said about uploads. The demo does not call them that, because its photos stay in the app. */
internal class UploadTexts(private val resources: Resources, private val isDemo: Boolean) {
    private fun text(@StringRes usual: Int, @StringRes demo: Int, vararg values: Any): String =
        resources.getString(if (isDemo) demo else usual, *values)

    private fun photos(count: Int) = resources.getQuantityString(R.plurals.photos, count, count)

    private fun count(@StringRes text: Int, count: Int) = if (count > 0) resources.getString(text, count) else null

    fun heading(now: UploadProgress): String = when {
        now.isPreparing -> resources.getString(R.string.upload_preparing, photos(now.active))
        now.active > 0 -> text(R.string.upload_active, R.string.demo_upload_active, now.finished, photos(now.total))
        now.total == 0 -> resources.getString(R.string.upload_nothing_new)
        now.failed > 0 -> text(R.string.upload_partly, R.string.demo_upload_partly, now.finished - now.failed, photos(now.total))
        else -> text(R.string.upload_done, R.string.demo_upload_done, photos(now.total))
    }

    /** What is sent so far, and of how much as soon as the size of every photo is known. */
    fun size(now: UploadProgress): String? {
        val sent = fileSize(now.sentBytes)
        val total = now.bytes
        return when {
            now.active == 0 || now.isPreparing -> null
            total != null -> resources.getString(R.string.upload_size_of, sent, fileSize(total))
            else -> if (isDemo) null else resources.getString(R.string.upload_sent, sent)
        }
    }

    private fun timeLeft(minutes: Int, width: MeasureFormat.FormatWidth): String {
        if (minutes == 0) return resources.getString(R.string.upload_time_minute)
        val hours = Measure(minutes / 60, MeasureUnit.HOUR).takeIf { minutes >= 60 }
        val rest = Measure(minutes % 60, MeasureUnit.MINUTE).takeIf { minutes % 60 > 0 }
        // All other texts are English too.
        val format = MeasureFormat.getInstance(Locale.ENGLISH, width)
        return resources.getString(R.string.upload_time_left, format.formatMeasures(*listOfNotNull(hours, rest).toTypedArray()))
    }

    /** How fast it goes, only for so many photos that it matters. */
    fun pace(now: UploadProgress): String? {
        if (!now.isLarge || now.active == 0) return null
        val pace = now.pace ?: return resources.getString(R.string.upload_estimating)
        val rate = pace.photosPerMinute
        return joinFacts(
            resources.getString(R.string.upload_speed, fileSize(pace.bytesPerSecond.toLong())),
            resources.getString(R.string.upload_rate, if (rate < 1) String.format(Locale.ROOT, "%.1f", rate) else "${rate.roundToInt()}"),
            timeLeft(pace.minutesLeft, MeasureFormat.FormatWidth.SHORT),
        )
    }

    /** What the photos are doing that did not fail. */
    fun details(now: UploadProgress): String {
        if (now.isPreparing) return count(R.string.duplicates_found, now.duplicates) ?: resources.getString(R.string.duplicates_checking)
        val isLong = now.isLarge && now.active > 0
        return joinFacts(
            count(R.string.upload_count_uploading, now.uploading).takeIf { isLong && !isDemo },
            count(R.string.upload_count_processing, now.processing).takeIf { isLong && !isDemo },
            count(R.string.upload_count_queued, now.active - now.uploading - now.processing).takeIf { isLong },
            resources.getString(R.string.upload_processing).takeIf { !now.isLarge && now.active > 0 && now.processing == now.active && !isDemo },
            now.duplicates.takeIf { it > 0 }?.let { resources.getQuantityString(R.plurals.upload_count_duplicates, it, it) },
        )
    }

    fun failures(now: UploadProgress): String? = count(R.string.upload_count_failed, now.failed)

    /** What is read aloud. */
    fun news(news: UploadNews): String {
        val now = news.progress
        val failure = text(R.string.upload_failure, R.string.demo_upload_failure)
        return when (news.event) {
            UploadNews.Event.Preparing -> heading(now)
            UploadNews.Event.Uploading -> {
                val started = text(R.string.upload_started, R.string.demo_upload_started, photos(now.total))
                if (now.failed > 0) "$started $failure" else started
            }
            UploadNews.Event.Failure -> failure
            UploadNews.Event.Quarter -> listOfNotNull(
                heading(now), size(now), now.pace?.let { timeLeft(it.minutesLeft, MeasureFormat.FormatWidth.WIDE) },
            ).joinToString(", ")
            UploadNews.Event.Finished ->
                listOfNotNull(heading(now), failures(now), details(now).ifEmpty { null }).joinToString(", ")
        }
    }
}

@Composable
private fun rememberTexts(gallery: GalleryViewModel): UploadTexts {
    val resources = LocalResources.current
    return remember(resources, gallery.isDemo) { UploadTexts(resources, gallery.isDemo) }
}

/** Reads aloud how far the uploads are, on every page. It lies above the page, because nothing is read of what is covered. */
@Composable
fun UploadAnnouncements(gallery: GalleryViewModel) {
    val news by gallery.uploads.news.collectAsStateWithLifecycle()
    val text = news?.let(rememberTexts(gallery)::news)
    Box(
        Modifier.size(1.dp).semantics {
            liveRegion = LiveRegionMode.Polite
            if (text != null) contentDescription = text
        },
    )
}

/** Shows how far the uploads are. Without anything left to do or to decide it is only a line, which opens the list of files. */
@Composable
fun UploadStatus(gallery: GalleryViewModel) {
    val items by gallery.uploads.items.collectAsStateWithLifecycle()
    if (items.isEmpty()) return
    val now by gallery.uploads.progress.collectAsStateWithLifecycle()
    val reviewed by gallery.uploads.reviewed.collectAsStateWithLifecycle()
    val reviews = remember(items) { uploadReviews(items) }
    val failed = remember(items) { items.filter(UploadItem::canRetry).map(UploadItem::id) }
    var isListing by rememberSaveable { mutableStateOf(false) }
    val texts = rememberTexts(gallery)
    val details = texts.details(now)
    if (now.active == 0 && reviewed == null && reviews.isEmpty() && failed.isEmpty()) {
        LinkButton(joinFacts(texts.heading(now), texts.failures(now), details), { isListing = true })
    } else {
        Column(
            Modifier.padding(vertical = 8.dp).fillMaxWidth().border(1.dp, palette.border, RoundedCornerShape(8.dp)).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(joinFacts(texts.heading(now), texts.size(now)), fontWeight = FontWeight.SemiBold)
            if (now.active > 0) UploadBar(now)
            texts.pace(now)?.let { MutedText(it) }
            if (details.isNotEmpty()) MutedText(details)
            texts.failures(now)?.let { Text(it, color = palette.error.text, fontSize = 14.4.sp) }
            reviewed?.let { ReviewMessage(it) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                reviews.firstOrNull()?.let { review ->
                    ActionButton(stringResource(R.string.duplicates_review), { gallery.reviewing = review.albumId }, isPrimary = true)
                }
                if (failed.isNotEmpty()) {
                    ActionButton(pluralStringResource(R.plurals.bulk_retry, failed.size, failed.size), { gallery.uploads.retry(failed) })
                }
                QuietButton(stringResource(R.string.upload_show_files), { isListing = true })
            }
        }
    }
    if (isListing) UploadFiles(items, now.percent, failed, gallery, onClose = { isListing = false })
}

@Composable
private fun UploadBar(now: UploadProgress) {
    val bytes = now.bytes ?: 0
    val share = if (bytes > 0) now.sentBytes.toFloat() / bytes else now.finished.toFloat() / now.total
    if (now.isPreparing) LinearProgressIndicator(Modifier.fillMaxWidth())
    else LinearProgressIndicator(progress = { share }, Modifier.fillMaxWidth())
}

/** Tells what became of the duplicates. */
@Composable
private fun ReviewMessage(result: ReviewResult) {
    val messages = result.restored.map { stringResource(R.string.duplicate_restored, it) } +
        result.problems.map { (name, problem) -> stringResource(R.string.photo_not_restored, name, problem.text()) } +
        listOfNotNull(result.skipped.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.duplicates_skipped, it, it) })
    MessageBox(
        messages.joinToString(" "),
        if (result.problems.isEmpty()) palette.warning else palette.error,
        Modifier.announced(),
    )
}

/** All files that were chosen since the gallery was opened, beginning with those that failed. */
@Composable
private fun UploadFiles(
    items: List<UploadItem>, percent: Map<String, Int>, failed: List<String>, gallery: GalleryViewModel, onClose: () -> Unit,
) {
    val sorted = remember(items) { items.sortedBy { it.stage != UploadStage.Failed } }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.upload_files)) },
        text = {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(sorted, key = UploadItem::id) { item ->
                    val name = item.name ?: stringResource(R.string.upload_unnamed, item.index + 1)
                    Column {
                        Text("${item.albumTitle}: $name")
                        MutedText(item.status(name, percent[item.id] ?: 0, gallery.isDemo))
                        if (item.canRetry) {
                            TextButton(onClick = { gallery.uploads.retry(listOf(item.id)) }) { Text(stringResource(R.string.retry)) }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
        dismissButton = {
            if (failed.size > 1) TextButton(onClick = { gallery.uploads.retry(failed) }) {
                Text(pluralStringResource(R.plurals.bulk_retry, failed.size, failed.size))
            }
        },
    )
}

/** @param sent the percentage of its bytes. */
@Composable
private fun UploadItem.status(name: String, sent: Int, isDemo: Boolean): String = when (stage) {
    UploadStage.Queued -> stringResource(R.string.upload_queued)
    UploadStage.Reading -> stringResource(R.string.upload_reading)
    UploadStage.Checking -> stringResource(R.string.duplicates_checking)
    UploadStage.Waiting -> stringResource(R.string.upload_waiting)
    UploadStage.Ready, UploadStage.Uploading -> when {
        retries > 0 -> stringResource(R.string.upload_retrying, retries, MOST_RETRIES, sent)
        stage == UploadStage.Ready -> stringResource(R.string.upload_ready)
        isDemo -> stringResource(R.string.demo_upload_progress)
        else -> stringResource(R.string.upload_progress, sent)
    }
    UploadStage.Processing -> stringResource(if (isDemo) R.string.demo_upload_progress else R.string.upload_processing)
    UploadStage.Succeeded -> stringResource(if (isDemo) R.string.demo_upload_succeeded else R.string.upload_succeeded)
    UploadStage.Duplicate -> joinFacts(stringResource(R.string.upload_duplicate), match?.text(name))
    UploadStage.Skipped ->
        if (isRestored) stringResource(R.string.upload_restored) else joinFacts(stringResource(R.string.upload_skipped), match?.text(name))
    UploadStage.Failed -> problem?.text().orEmpty()
}
