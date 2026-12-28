package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.gallery.FacePhoto
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.ui.theme.palette

/**
 * @property onPerson shows all photos of a person.
 * @property recognition finds and suggests people, or null when this user cannot use it in the album.
 * @property picture shows a face.
 * @property canTagAll whether this user can tag people in all photos of the album, or null when that depends on the photo.
 */
class ViewerFaces(
    val controller: FaceTagsController,
    val nameLength: Int,
    val onPerson: (personId: String) -> Unit,
    val recognition: RecognitionController? = null,
    val picture: @Composable (face: FacePhoto, modifier: Modifier) -> Unit = { _, _ -> },
    val canTagAll: Boolean? = null,
) {
    /** The faces in this photo that recognition found and nobody named. */
    fun open(): List<OpenFace> {
        val photoId = controller.photoId
        if (recognition == null || photoId == null || !controller.canTag || controller.tags == null) return emptyList()
        return recognition.known.openIn(photoId, controller.editVersion)
    }
}

/** Who is in the photo, for everybody in the album. */
@Composable
fun FacesOverview(faces: ViewerFaces) {
    val controller = faces.controller
    val tags = controller.tags
    DisableSelection {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Heading(stringResource(R.string.face_people), 17.6.sp)
            if (tags == null) {
                LoadingPeople(controller)
                return@Column
            }
            val guesses = faces.open().filter { it.person != null }
            if (tags.isEmpty() && guesses.isEmpty()) MutedText(stringResource(R.string.face_nobody))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val label = stringResource(R.string.face_open)
                // Somebody can have several boxes, for example in a mirror.
                tags.map { it.person }.distinctBy { it.id }.forEach { person ->
                    SuggestionChip(
                        { faces.onPerson(person.id) },
                        { Text(person.name) },
                        Modifier.semantics { onClick(label, null) },
                    )
                }
            }
            if (faces.recognition != null) Guesses(faces, faces.recognition, guesses)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                if (guesses.isNotEmpty() || tags.any { it.area != null }) {
                    FilterChip(
                        controller.showsBoxes,
                        { controller.showsBoxes = !controller.showsBoxes },
                        { Text(stringResource(R.string.face_boxes)) },
                    )
                }
                if (controller.canTag) StartButton(controller)
            }
        }
    }
}

/** Whom the faces without a name look like. The user has the last word. */
@Composable
private fun Guesses(faces: ViewerFaces, recognition: RecognitionController, guesses: List<OpenFace>) {
    val usesKeys = usesKeys()
    val isBusy = recognition.isSaving
    val answer = recognition.answer
    val problem = recognition.problem
    when {
        isBusy -> NoticeText(stringResource(R.string.saving))
        problem != null -> ErrorText(problem.text())
        answer == null -> Unit
        answer.done == 0 -> ErrorText(stringResource(R.string.recognition_not_tagged))
        answer.notConnected != null -> ErrorText(stringResource(R.string.recognition_not_connected, answer.name, answer.notConnected.text()))
        else -> NoticeText(stringResource(if (answer.isNamed) R.string.face_added else R.string.recognition_is_not, answer.name))
    }
    if (guesses.isEmpty()) return
    MutedText(stringResource(R.string.recognition_photo_suggestions))
    guesses.forEach { face ->
        val person = face.person ?: return@forEach
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            faces.picture(face.photo, Modifier.padding(4.dp).dashedCircle(palette.muted).size(40.dp))
            Column(Modifier.padding(horizontal = 8.dp)) {
                Text(stringResource(R.string.recognition_guess, person.name), fontStyle = FontStyle.Italic)
                face.from?.let { MutedText(stringResource(R.string.recognition_from, it.albumTitle)) }
            }
            val yes = stringResource(R.string.recognition_yes_named, person.name)
            val no = stringResource(R.string.recognition_no_named, person.name)
            val change = stringResource(R.string.recognition_change_named, person.name)
            QuietButton(
                stringResource(R.string.recognition_yes),
                { recognition.name(listOf(face), person.name, face.from?.place) },
                Modifier.semantics { contentDescription = yes },
                enabled = !isBusy,
            )
            QuietButton(
                stringResource(R.string.recognition_no),
                { recognition.reject(listOf(face), person) },
                Modifier.semantics { contentDescription = no },
                enabled = !isBusy,
            )
            QuietButton(
                stringResource(R.string.recognition_change),
                {
                    recognition.clear()
                    if (faces.controller.select(face) && usesKeys) faces.controller.wantsFocus = FacePart.Name
                },
                Modifier.semantics { contentDescription = change },
                enabled = !isBusy,
            )
        }
    }
}

@Composable
private fun StartButton(controller: FaceTagsController) {
    val focus = remember { FocusRequester() }
    val usesKeys = usesKeys()
    LaunchedEffect(controller.wantsFocus) {
        if (controller.wantsFocus != FacePart.Start) return@LaunchedEffect
        controller.wantsFocus = null
        focus.requestFocus()
    }
    ActionButton(
        stringResource(R.string.face_tag),
        onClick = {
            controller.start()
            if (usesKeys) controller.wantsFocus = FacePart.Name
        },
        Modifier.focusRequester(focus),
    )
}

@Composable
private fun LoadingPeople(controller: FaceTagsController) {
    val problem = controller.problem
    if (problem == null) {
        Text(stringResource(R.string.face_loading), Modifier.announced())
    } else {
        ErrorText(problem.text())
        ToolButton(stringResource(R.string.retry), onClick = controller::load)
    }
}

/**
 * Tags people in the photo, together with the boxes on it.
 *
 * @param onStep goes to the photo before or after this one. Null when there is only one.
 */
@Composable
fun FaceEditor(faces: ViewerFaces, onStep: ((Int) -> Unit)?) {
    val controller = faces.controller
    val draft = controller.draft ?: return
    val usesKeys = usesKeys()
    val focusManager = LocalFocusManager.current
    LaunchedEffect(controller.notice) {
        if (controller.notice == null) return@LaunchedEffect
        // Without the keyboard there is room for the photo again.
        if (usesKeys) controller.wantsFocus = FacePart.Name else focusManager.clearFocus()
    }
    fun step(by: Int) {
        if (onStep == null || !controller.release()) return
        // Shows the next photo, which the keyboard would cover.
        if (!usesKeys) focusManager.clearFocus()
        onStep(by)
    }
    DisableSelection {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Heading(stringResource(R.string.face_tag), 17.6.sp, Modifier.weight(1f))
                if (onStep != null) {
                    IconAction(R.drawable.chevron_left, stringResource(R.string.previous_photo), { step(-1) })
                    IconAction(R.drawable.chevron_right, stringResource(R.string.next_photo), { step(1) })
                }
                QuietButton(
                    stringResource(R.string.done),
                    onClick = {
                        controller.stop()
                        if (!controller.isTagging) controller.wantsFocus = FacePart.Start
                    },
                )
            }
            MutedText(stringResource(draft.hint))
            NameField(faces, draft, onAfter = { if (usesKeys) controller.wantsFocus = FacePart.Name })
            if (usesKeys && draft.area != null && controller.isPhotoShown) MutedText(stringResource(R.string.face_keys))
            val tags = controller.tags
            if (tags == null) LoadingPeople(controller) else TaggedPeople(controller, tags, draft)
        }
    }
}

private val FaceDraft.hint
    get() = when {
        tag?.hidden == true && area == null -> R.string.face_hint_hidden
        tag != null -> if (area != null) R.string.face_hint_change else R.string.face_hint_mention
        else -> if (area != null) R.string.face_hint_box else R.string.face_hint_new
    }

/** @param onAfter is called when a button has done its work and may be gone. */
@Composable
private fun NameField(faces: ViewerFaces, draft: FaceDraft, onAfter: () -> Unit) {
    val controller = faces.controller
    val usesKeys = usesKeys()
    val focusManager = LocalFocusManager.current
    val view = remember { BringIntoViewRequester() }
    val focus = remember { FocusRequester() }
    var isFocused by remember { mutableStateOf(false) }
    var height by remember { mutableIntStateOf(0) }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(isFocused, height, keyboard, draft.area != null) {
        if (isFocused || draft.area != null) {
            // The next frame knows where everything is now.
            withFrameNanos { }
            view.bringIntoView()
        }
    }
    LaunchedEffect(controller.wantsFocus) {
        if (controller.wantsFocus != FacePart.Name) return@LaunchedEffect
        controller.wantsFocus = null
        focus.requestFocus()
    }
    val refusal = controller.refusal
    val isBusy = controller.isSaving
    Column(Modifier.fillMaxWidth().bringIntoViewRequester(view).onSizeChanged { height = it.height }) {
        OutlinedTextField(
            draft.name,
            // Never leaves half of a character at the end.
            { controller.rename(it.take(faces.nameLength).dropLastWhile(Char::isHighSurrogate)) },
            Modifier.fillMaxWidth().focusRequester(focus).onFocusChanged { isFocused = it.isFocused },
            readOnly = isBusy,
            label = { Text(stringResource(R.string.profile_name)) },
            supportingText = if (refusal != FaceRefusal.NoName) null else ({ Text(stringResource(R.string.face_no_name), Modifier.announced()) }),
            isError = refusal == FaceRefusal.NoName,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions { controller.save() },
            singleLine = true,
        )
        val suggestions = controller.suggestions
        if (suggestions.isNotEmpty()) {
            MutedText(stringResource(R.string.face_suggestions))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                suggestions.forEach { name ->
                    SuggestionChip(
                        {
                            controller.rename(name)
                            controller.save()
                        },
                        { Text(name) },
                        enabled = !isBusy,
                    )
                }
            }
        }
        OfferChips(controller.suggestedOffers, !isBusy, controller::choose)
        draft.from?.let { MutedText(stringResource(R.string.recognition_also_connects, it.name, it.albumTitle)) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            ActionButton(stringResource(R.string.save), { controller.save() }, isPrimary = true, enabled = !isBusy)
            if (draft.isOpen) {
                QuietButton(
                    stringResource(R.string.cancel),
                    onClick = {
                        controller.cancel()
                        onAfter()
                    },
                    enabled = !isBusy,
                )
            }
            if (draft.area == null && draft.tag?.hidden != true && controller.isPhotoShown) {
                QuietButton(
                    stringResource(R.string.face_box_add),
                    onClick = {
                        controller.addBox()
                        if (usesKeys) controller.wantsFocus = FacePart.Box else focusManager.clearFocus()
                    },
                    enabled = !isBusy,
                )
            }
            if (draft.tag != null) QuietButton(stringResource(R.string.remove_tag), controller::remove, enabled = !isBusy)
        }
        val notice = controller.notice
        when {
            isBusy -> NoticeText(stringResource(R.string.saving))
            refusal == FaceRefusal.Unsaved -> ErrorText(stringResource(R.string.face_unsaved))
            refusal is FaceRefusal.Failed -> ErrorText(refusal.problem.text())
            notice != null -> NoticeText(notice.text())
        }
    }
}

@Composable
private fun FaceNotice.text() = stringResource(
    when (kind) {
        FaceNotice.Kind.Added -> R.string.face_added
        FaceNotice.Kind.Saved -> R.string.face_saved
        FaceNotice.Kind.Removed -> R.string.face_removed
    },
    name,
)

/** Everybody in the photo, to change or remove a tag. This also reaches people without a box. */
@Composable
private fun TaggedPeople(controller: FaceTagsController, tags: List<FaceTag>, draft: FaceDraft) {
    if (tags.isEmpty()) return
    val usesKeys = usesKeys()
    Column {
        MutedText(stringResource(R.string.face_people))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            tags.forEach { tag ->
                val isSelected = tag.id == draft.tag?.id
                FilterChip(
                    isSelected,
                    onClick = {
                        if (isSelected) {
                            if (controller.release()) controller.cancel()
                        } else if (controller.select(tag) && usesKeys) {
                            controller.wantsFocus = if (tag.area != null && controller.isPhotoShown) FacePart.Box else FacePart.Name
                        }
                    },
                    label = {
                        Text(
                            when {
                                tag.area != null -> tag.person.name
                                tag.hidden -> stringResource(R.string.face_box_hidden, tag.person.name)
                                else -> stringResource(R.string.face_box_none, tag.person.name)
                            },
                        )
                    },
                    enabled = !controller.isSaving,
                )
            }
        }
    }
}

@Composable
private fun usesKeys() = LocalInputModeManager.current.inputMode == InputMode.Keyboard
