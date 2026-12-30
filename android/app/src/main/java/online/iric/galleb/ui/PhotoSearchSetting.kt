package online.iric.galleb.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.PhotoSearchProgress
import online.iric.galleb.gallery.Role

private val REFRESH_AFTER = 5.seconds
private val RETRY_AFTER = 30.seconds

/**
 * What photo search does in this album, and where an Admin turns it on and off.
 *
 * @param onSwitched called after the album was changed.
 */
@Composable
internal fun PhotoSearchFacts(model: AlbumViewModel, album: Album, details: AlbumDetails, onSwitched: () -> Unit) {
    val rules = details.photoSearch ?: return
    val isAdmin = details.role == Role.Admin
    if (!rules.on && !isAdmin) return
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    // What the open dialog is about. The rules change before it closes.
    var switchesOn by rememberSaveable { mutableStateOf<Boolean?>(null) }
    Heading(stringResource(R.string.photo_search), 20.sp, Modifier.padding(top = 40.dp, bottom = 8.dp))
    val text = when {
        !rules.on -> R.string.photo_search_about_off
        isAdmin -> R.string.photo_search_about_on_admin
        else -> R.string.photo_search_about_on
    }
    MutedText(stringResource(text), Modifier.padding(bottom = 12.dp))
    if (rules.on) Progress(model)
    if (isAdmin) {
        ActionButton(
            stringResource(if (rules.on) R.string.photo_search_turn_off else R.string.photo_search_turn_on),
            onClick = {
                model.mutations.clear()
                switchesOn = !rules.on
            },
            enabled = !mutation.busy,
        )
    }
    when (switchesOn) {
        true -> TurnOnPhotoSearch(model, album, onClose = { switchesOn = null }, onSwitched)
        false -> TurnOffPhotoSearch(model, album, onClose = { switchesOn = null }, onSwitched)
        null -> Unit
    }
}

/** How far the gallery service is. It is asked again and again, until all photos are processed. */
@Composable
private fun Progress(model: AlbumViewModel) {
    val load by model.searchProgress.state.collectAsStateWithLifecycle()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(model, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                model.searchProgress.refresh().join()
                val (progress, problem) = model.searchProgress.state.value
                if (problem == null && progress?.waiting == 0) break
                delay(if (problem == null) REFRESH_AFTER else RETRY_AFTER)
            }
        }
    }
    val progress = load.data
    Column(Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
        if (progress != null && progress.waiting > 0 && load.problem == null) {
            val label = stringResource(R.string.photo_search_progress)
            LinearProgressIndicator(
                { (progress.done + progress.failed).toFloat() / progress.total },
                Modifier.fillMaxWidth().padding(bottom = 8.dp).semantics { contentDescription = label },
            )
        }
        MutedText(
            when {
                load.problem != null -> stringResource(R.string.photo_search_progress_problem)
                progress == null -> stringResource(R.string.photo_search_progress_loading)
                else -> progress.text()
            },
        )
    }
}

@Composable
private fun PhotoSearchProgress.text(): String {
    if (total == 0) return stringResource(R.string.photo_search_new_photos)
    val processed = pluralStringResource(R.plurals.photo_search_processed, total, done, total)
    return listOfNotNull(
        when {
            waiting > 0 -> "$processed ${stringResource(R.string.photo_search_continues)}"
            failed > 0 -> processed
            else -> stringResource(R.string.photo_search_all_processed, total)
        },
        if (failed > 0) pluralStringResource(R.plurals.photo_search_failed, failed, failed) else null,
    ).joinToString(" ")
}

/** Explains photo search before an Admin turns it on for the album. */
@Composable
private fun TurnOnPhotoSearch(model: AlbumViewModel, album: Album, onClose: () -> Unit, onSwitched: () -> Unit) {
    val resources = LocalResources.current
    SwitchDialog(
        stringResource(R.string.photo_search_turn_on_question, album.title),
        model, R.string.recognition_confirm_on, onClose,
        onConfirm = {
            model.mutations.run({ onClose(); onSwitched() }, message = resources.getString(R.string.photo_search_is_on)) {
                model.switchPhotoSearch(true)
                false
            }
        },
    ) {
        Text(stringResource(R.string.photo_search_turn_on_text))
        Point(R.string.recognition_where, R.string.photo_search_where_text)
        Point(R.string.recognition_stored, R.string.photo_search_stored_text)
        Point(R.string.photo_search_who, R.string.photo_search_who_text)
        Point(R.string.recognition_removal, R.string.photo_search_removal_text)
    }
}

@Composable
private fun TurnOffPhotoSearch(model: AlbumViewModel, album: Album, onClose: () -> Unit, onSwitched: () -> Unit) {
    val resources = LocalResources.current
    SwitchDialog(
        stringResource(R.string.photo_search_turn_off_question),
        model, R.string.recognition_confirm_off, onClose,
        onConfirm = {
            model.mutations.run(
                { onClose(); onSwitched() },
                message = resources.getString(R.string.photo_search_is_off),
                pendingMessage = resources.getString(R.string.photo_search_is_off_pending),
            ) { model.switchPhotoSearch(false).cleanupPending }
        },
    ) {
        Text(stringResource(R.string.photo_search_turn_off_text, album.title))
    }
}
