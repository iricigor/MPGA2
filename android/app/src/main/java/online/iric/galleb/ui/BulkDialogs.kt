package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.delay
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.BulkResult
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.SkipReason
import online.iric.galleb.gallery.TAG_LIMIT
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.gallery.countTags
import online.iric.galleb.gallery.deleting
import online.iric.galleb.gallery.moving
import online.iric.galleb.gallery.tagging
import online.iric.galleb.gallery.tagsOf

/** One request moves no more photos than this, so that it ends before the gallery service gives up. */
private const val MOVE_SIZE = 10

/**
 * Asks about the [action], shows how far it is, and what it could not do.
 *
 * @param photos all photos of the album.
 * @param chosen the photos to change. Their details are loaded before the user is asked anything.
 * @param action null when the user asks for nothing.
 * @param onAction receives null when the question is answered.
 * @param onFinished receives the photos that are left to try again.
 */
@Composable
fun BulkDialogs(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    chosen: List<Photo>,
    action: BulkAction?,
    onAction: (BulkAction?) -> Unit,
    onFinished: (Set<String>) -> Unit,
) {
    // Not before the photos are listed, which takes a moment after Android removed the app from memory.
    val isAsking = action != null && (chosen.isNotEmpty() || model.asked != null)
    LaunchedEffect(isAsking) { model.ask(if (isAsking) chosen.map { it.id } else null) }
    val state by model.bulk.state.collectAsStateWithLifecycle()
    val current = state
    val result = current?.result
    if (current != null && result != null) {
        Outcome(current, result, album, gallery.isDemo, model.bulk::retry) {
            model.bulk.close()
            onFinished(result.left.toSet())
        }
        return
    }
    if (current != null) {
        Progress(current, model.bulk::stop)
        return
    }
    val asked = model.asked
    if (action == null || asked == null) return
    val close = { onAction(null) }
    val load by asked.state.collectAsStateWithLifecycle()
    val complete = load.data
    if (complete == null) {
        Preparation(stringResource(action.title), load.problem, onRetry = { asked.refresh() }, close)
        return
    }
    if (complete.isEmpty()) {
        Refusal(stringResource(action.title), stringResource(R.string.selection_gone)) {
            close()
            onFinished(emptySet())
        }
        return
    }
    val refresh: suspend () -> Unit = {
        gallery.onPhotosChanged(album.id)
        model.refreshBin()
    }
    fun start(job: BulkJob, ids: List<String>, skipped: Map<SkipReason, Int>) {
        model.bulk.start(job, ids, skipped.filterValues { it > 0 })
        close()
    }
    val allowed = complete.filter { if (action == BulkAction.Tag) it.description?.canEdit == true else it.canDelete }
    val others = complete.size - allowed.size
    if (allowed.isEmpty()) {
        Refusal(stringResource(action.title), stringResource(action.none), close)
        return
    }
    when (action) {
        BulkAction.Delete -> DeleteDialog(album, allowed.size, others, gallery.isDemo, close) {
            val job = BulkJob(action, refresh = refresh) { onCleanup -> gallery.api.deleting(album.id, onCleanup) }
            start(job, allowed.map { it.id }, mapOf(SkipReason.Forbidden to others))
        }
        BulkAction.Move -> MoveDialog(gallery, album, allowed, others, close) { target, moving ->
            val size = (album.details?.movePhotos ?: 1).coerceIn(1, MOVE_SIZE)
            val job = BulkJob(action, size, target.title, refresh) { gallery.api.moving(album.id, target.id) }
            start(job, moving, mapOf(SkipReason.Forbidden to others, SkipReason.Duplicate to allowed.size - moving.size))
        }
        BulkAction.Tag -> TagDialog(photos, allowed, others, close) { add, remove ->
            val job = BulkJob(action, refresh = refresh) { gallery.api.tagging(album.id, allowed, add, remove) }
            start(job, allowed.map { it.id }, mapOf(SkipReason.Forbidden to others))
        }
    }
}

private val BulkAction.title
    get() = when (this) {
        BulkAction.Delete -> R.string.delete_photos
        BulkAction.Move -> R.string.move_photos
        BulkAction.Tag -> R.string.edit_tags
    }

private val BulkAction.none
    get() = when (this) {
        BulkAction.Delete -> R.string.bulk_delete_none
        BulkAction.Move -> R.string.bulk_move_none
        BulkAction.Tag -> R.string.bulk_tag_none
    }

/** @param isSafe whether nothing is lost when the user taps beside the dialog. */
@Composable
internal fun QuestionDialog(
    title: String,
    confirm: String,
    onConfirm: () -> Unit,
    onClose: () -> Unit,
    isReady: Boolean = true,
    isSafe: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) = AlertDialog(
    onDismissRequest = onClose,
    properties = DialogProperties(dismissOnClickOutside = isSafe),
    title = { Text(title) },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    },
    confirmButton = { Button(onConfirm, enabled = isReady) { Text(confirm) } },
    dismissButton = { TextButton(onClose) { Text(stringResource(R.string.cancel)) } },
)

/**
 * Shows that the details of the photos are on their way, or why they can't be loaded. It covers the page from the start, so
 * that nobody goes on to something else before the question is there, but can be seen only if that takes a moment.
 */
@Composable
private fun Preparation(title: String, problem: Problem?, onRetry: () -> Unit, onClose: () -> Unit) {
    var isSlow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(300.milliseconds)
        isSlow = true
    }
    val isVisible = isSlow || problem != null
    AlertDialog(
        onDismissRequest = onClose,
        modifier = Modifier.alpha(if (isVisible) 1f else 0f),
        // A second tap on the button doesn't close what nobody has seen yet.
        properties = DialogProperties(dismissOnClickOutside = isVisible),
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (problem == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                Text(problem?.text() ?: stringResource(R.string.selection_loading), Modifier.announced())
            }
        },
        confirmButton = { if (problem != null) Button(onRetry) { Text(stringResource(R.string.retry)) } },
        dismissButton = { TextButton(onClose, enabled = isVisible) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun Refusal(title: String, text: String, onClose: () -> Unit) = AlertDialog(
    onDismissRequest = onClose,
    title = { Text(title) },
    text = { Text(text) },
    confirmButton = { TextButton(onClose) { Text(stringResource(R.string.close)) } },
)

@Composable
private fun DeleteDialog(album: Album, count: Int, others: Int, isDemo: Boolean, onClose: () -> Unit, onDelete: () -> Unit) {
    val binDays = album.details?.binDays ?: 0
    QuestionDialog(
        pluralStringResource(R.plurals.delete_question, count, count),
        pluralStringResource(R.plurals.delete_count, count, count),
        onDelete, onClose,
    ) {
        if (binDays > 0) Text(pluralStringResource(R.plurals.delete_to_bin, count, count, album.title, binDays))
        else Text(stringResource(if (isDemo) R.string.demo_delete_warning else R.string.delete_warning))
        if (others > 0) MutedText(pluralStringResource(R.plurals.bulk_others_delete, others, others))
    }
}

/** @param onMove receives the IDs of the photos that move. */
@Composable
private fun MoveDialog(
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    others: Int,
    onClose: () -> Unit,
    onMove: (Album, List<String>) -> Unit,
) {
    val listing by gallery.listing.collectAsStateWithLifecycle()
    val targets = listing.data.orEmpty().filter { it.id != album.id && it.details?.role?.canEdit == true }
    if (targets.isEmpty()) {
        Refusal(stringResource(R.string.move_photos), stringResource(R.string.move_no_target), onClose)
        return
    }
    var targetId by rememberSaveable { mutableStateOf<String?>(null) }
    var leavesOut by rememberSaveable { mutableStateOf(true) }
    val target = targets.find { it.id == targetId }
    /** Null until it is known which of the photos the other album has. */
    var known by remember(target?.id) { mutableStateOf<Set<String>?>(null) }
    LaunchedEffect(target?.id) {
        if (target == null) return@LaunchedEffect
        known = try {
            gallery.api.findPhotos(target.id, photos.mapNotNull { it.digest }).filter { !it.inBin }.map { it.digest }.toSet()
        } catch (_: GalleryException) {
            // Only a hint is missing. The photos can move all the same.
            emptySet()
        }
    }
    val duplicates = photos.count { it.digest != null && it.digest in known.orEmpty() }
    val moving = if (leavesOut) photos.filter { it.digest == null || it.digest !in known.orEmpty() } else photos
    val count = moving.size
    QuestionDialog(
        stringResource(R.string.move_photos),
        if (count > 0) pluralStringResource(R.plurals.move_count, count, count) else stringResource(R.string.move),
        { if (target != null) onMove(target, moving.map { it.id }) },
        onClose,
        isReady = target != null && known != null && count > 0,
    ) {
        ChoiceField(
            stringResource(R.string.move_to),
            listOf(Option<String?>(null, stringResource(R.string.choose_album))) + targets.map { Option(it.id, it.title) },
            target?.id,
            { targetId = it },
            Modifier.fillMaxWidth(),
        )
        if (target != null && duplicates > 0) {
            WideCheckRow(pluralStringResource(R.plurals.move_leave_out, duplicates, duplicates, target.title), leavesOut) { leavesOut = it }
        }
        Text(
            if (target == null) stringResource(R.string.move_visible_other, album.title)
            else stringResource(R.string.move_visible, target.title, album.title),
        )
        Text(stringResource(R.string.move_keeps))
        if (others > 0) MutedText(pluralStringResource(R.plurals.bulk_others_move, others, others))
    }
}

@Composable
internal fun WideCheckRow(text: String, isOn: Boolean, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(isOn, role = Role.Checkbox, onValueChange = onChange),
    Arrangement.spacedBy(12.dp),
    Alignment.CenterVertically,
) {
    Checkbox(isOn, onCheckedChange = null)
    Text(text)
}

/**
 * @param photos all photos of the album, for the suggestions.
 * @param onSave receives the tags to add and those to remove.
 */
@Composable
private fun TagDialog(
    photos: List<Photo>,
    chosen: List<Photo>,
    others: Int,
    onClose: () -> Unit,
    onSave: (List<String>, List<String>) -> Unit,
) {
    val input = rememberTagInput(emptyList(), remember(photos) { tagsOf(photos) })
    val present = remember(chosen) { countTags(chosen) }
    var removed by rememberSaveable { mutableStateOf(ArrayList<String>()) }
    var isMissing by rememberSaveable { mutableStateOf(false) }
    val isEmpty = input.typed.isBlank() && input.tags.isEmpty() && removed.isEmpty()
    QuestionDialog(
        pluralStringResource(R.plurals.edit_tags_count, chosen.size, chosen.size),
        stringResource(R.string.save),
        {
            isMissing = isEmpty
            if (!isEmpty && input.take()) onSave(input.tags, removed - input.tags.toSet())
        },
        onClose,
        isSafe = isEmpty,
    ) {
        val missing = stringResource(if (present.isEmpty()) R.string.tags_missing else R.string.tags_missing_choice)
        TagField(
            input, stringResource(R.string.add_tags), stringResource(R.string.add_tags_advice, TAG_LIMIT),
            without = present.filter { it.second == chosen.size }.map { it.first },
            error = missing.takeIf { isMissing && isEmpty },
        )
        if (present.isNotEmpty()) {
            Column {
                MutedText(stringResource(R.string.tags_to_remove))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    present.forEach { (tag, count) ->
                        val label = pluralStringResource(R.plurals.remove_tag_from, count, count, tag)
                        FilterChip(
                            selected = tag in removed,
                            onClick = { removed = ArrayList(if (tag in removed) removed - tag else removed + tag) },
                            label = { Text("$tag · $count", Modifier.semantics { contentDescription = label }) },
                            leadingIcon = if (tag in removed) ({ AppSymbol(R.drawable.check, null, 18.dp) }) else null,
                        )
                    }
                }
            }
        }
        if (others > 0) MutedText(pluralStringResource(R.plurals.bulk_others_tag, others, others))
    }
}

@Composable
private fun Progress(state: BulkState, onStop: () -> Unit) = AlertDialog(
    // The dialog stays until all photos are settled. The user can stop instead.
    onDismissRequest = {},
    title = { Text(stringResource(state.job.action.title)) },
    text = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            LinearProgressIndicator(progress = { state.settled.toFloat() / state.total }, modifier = Modifier.fillMaxWidth())
            Text(stringResource(R.string.bulk_of, state.settled, photoCount(state.total)))
        }
    },
    confirmButton = {
        TextButton(onStop, enabled = !state.isStopping) {
            Text(stringResource(if (state.isStopping) R.string.bulk_stopping else R.string.bulk_stop))
        }
    },
)

/** Tells what an action did. A short message is enough when there is nothing to decide. */
@Composable
private fun Outcome(state: BulkState, result: BulkResult, album: Album, isDemo: Boolean, onRetry: () -> Unit, onClose: () -> Unit) {
    val done = doneText(state.job, result.done, (album.details?.binDays ?: 0) > 0)
    val needsCleanup = state.needsCleanup && !isDemo
    if (result.left.isEmpty() && result.skipped.isEmpty() && !needsCleanup) {
        val context = LocalContext.current
        LaunchedEffect(state) {
            context.tell(done)
            onClose()
        }
        return
    }
    val left = result.left.size
    AlertDialog(
        onDismissRequest = onClose,
        title = {
            Text(
                stringResource(
                    when {
                        left == 0 -> state.job.action.title
                        result.isStopped -> R.string.bulk_stopped
                        else -> R.string.bulk_incomplete
                    },
                ),
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (result.done > 0) Text(done)
                result.skipped.forEach { (reason, count) -> Text(skippedText(reason, count, state.job, album.title)) }
                if (left > 0) {
                    val problem = result.problem?.text()
                    Text(
                        when {
                            problem != null -> pluralStringResource(R.plurals.bulk_left_reason, left, left, problem)
                            result.isStopped -> pluralStringResource(R.plurals.bulk_left_stopped, left, left)
                            else -> pluralStringResource(R.plurals.bulk_left, left, left)
                        },
                    )
                }
                if (needsCleanup) Text(stringResource(R.string.cleanup_pending))
            }
        },
        confirmButton = {
            if (left > 0) {
                Button(onRetry) {
                    Text(pluralStringResource(if (result.isStopped) R.plurals.bulk_continue else R.plurals.bulk_retry, left, left))
                }
            } else {
                TextButton(onClose) { Text(stringResource(R.string.close)) }
            }
        },
        dismissButton = if (left > 0) ({ TextButton(onClose) { Text(stringResource(R.string.close)) } }) else null,
    )
}

@Composable
private fun doneText(job: BulkJob, count: Int, hasBin: Boolean): String = when (job.action) {
    BulkAction.Delete -> pluralStringResource(if (hasBin) R.plurals.deleted_to_bin else R.plurals.deleted_photos, count, count)
    BulkAction.Move -> pluralStringResource(R.plurals.moved_photos, count, count, job.target.orEmpty())
    BulkAction.Tag -> pluralStringResource(R.plurals.tags_saved, count, count)
}

@Composable
private fun skippedText(reason: SkipReason, count: Int, job: BulkJob, title: String): String = when (reason) {
    SkipReason.Forbidden -> pluralStringResource(
        when (job.action) {
            BulkAction.Delete -> R.plurals.bulk_skipped_delete
            BulkAction.Move -> R.plurals.bulk_skipped_move
            BulkAction.Tag -> R.plurals.bulk_skipped_tag
        },
        count, count,
    )
    SkipReason.Gone -> pluralStringResource(R.plurals.bulk_skipped_gone, count, count, title)
    SkipReason.Duplicate -> pluralStringResource(R.plurals.bulk_skipped_duplicate, count, count, job.target.orEmpty())
    SkipReason.TooManyTags -> pluralStringResource(R.plurals.bulk_skipped_full, count, count, TAG_LIMIT)
}
