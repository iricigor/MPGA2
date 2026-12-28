package online.iric.galleb.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.CAPTION_LIMIT
import online.iric.galleb.gallery.Description
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.TAG_LIMIT
import online.iric.galleb.gallery.tagsOf
import online.iric.galleb.ui.theme.palette

/** The caption and the tags of a photo. Shows nothing where there are none and the user cannot add any. */
@Composable
fun DescriptionSection(description: Description, onEdit: (() -> Unit)?) {
    if (description.isEmpty && onEdit == null) return
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        DescriptionText(description)
        if (onEdit != null) {
            ActionButton(stringResource(if (description.isEmpty) R.string.add_description else R.string.edit_description), onEdit)
        }
    }
}

@Composable
private fun DescriptionText(description: Description) {
    if (description.caption.isNotEmpty()) Text(description.caption)
    if (description.tags.isEmpty()) return
    val label = stringResource(R.string.tags_are, description.tags.joinToString())
    FlowRow(
        Modifier.semantics(mergeDescendants = true) { contentDescription = label },
        Arrangement.spacedBy(6.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        description.tags.forEach { tag ->
            Text(
                tag,
                Modifier.border(1.dp, palette.controlBorder, RoundedCornerShape(16.dp)).padding(horizontal = 10.dp, vertical = 4.dp),
                fontSize = 14.4.sp,
            )
        }
    }
}

/** Changes the caption and the tags of a [photo], and suggests tags that other [photos] of the album have. */
@Composable
fun DescriptionDialog(
    model: AlbumViewModel,
    photo: Photo,
    photos: List<Photo>,
    onClose: () -> Unit,
) {
    val original = photo.description ?: return
    var caption by rememberSaveable { mutableStateOf(original.caption) }
    val known = remember(photos) { tagsOf(photos) }
    val tags = rememberTagInput(original.tags, known)
    var version by rememberSaveable { mutableIntStateOf(original.version) }
    val state by model.mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.mutations.clear() }
    val theirs = (state.problem as? Problem.DescriptionChanged)?.latest
    LaunchedEffect(theirs) { if (theirs != null) version = theirs.version }
    val isChanged = caption != original.caption || tags.tags != original.tags || tags.typed.isNotBlank()

    fun save() {
        if (!tags.take()) return
        model.mutations.run(onSuccess = onClose) {
            model.describe(photo.id, Description(caption, tags.tags, version))
            false
        }
    }

    fun close() {
        if (version != original.version) model.page.reload()
        onClose()
    }

    AlertDialog(
        onDismissRequest = { if (!state.busy) close() },
        // A tap beside the dialog does not throw away what was written.
        properties = DialogProperties(dismissOnClickOutside = !isChanged),
        title = { Text(stringResource(R.string.caption_and_tags)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    caption,
                    // Never leaves half of a character at the end.
                    { caption = it.take(CAPTION_LIMIT).dropLastWhile(Char::isHighSurrogate) },
                    Modifier.fillMaxWidth(),
                    enabled = !state.busy,
                    label = { Text(stringResource(R.string.caption)) },
                    supportingText = { Text(stringResource(R.string.caption_advice, CAPTION_LIMIT)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    minLines = 3,
                )
                TagField(
                    tags, stringResource(R.string.tags), stringResource(R.string.tags_advice, TAG_LIMIT),
                    enabled = !state.busy,
                )
                MutationMessage(model.mutations)
                if (theirs != null) {
                    Text(
                        stringResource(if (theirs.isEmpty) R.string.their_description_empty else R.string.their_description),
                        fontWeight = FontWeight.SemiBold,
                    )
                    DescriptionText(theirs)
                    ActionButton(stringResource(R.string.keep_theirs), ::close)
                }
            }
        },
        confirmButton = { Button(enabled = !state.busy, onClick = ::save) { Text(stringResource(R.string.save)) } },
        dismissButton = { TextButton(enabled = !state.busy, onClick = ::close) { Text(stringResource(R.string.cancel)) } },
    )
}
