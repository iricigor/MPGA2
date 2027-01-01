package online.iric.galleb.ui

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.suggestTags
import online.iric.galleb.gallery.tidyName
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.ui.theme.palette

/** Explains recognition before an Admin turns it on for the album. */
@Composable
fun TurnOnDialog(model: AlbumViewModel, album: Album, onClose: () -> Unit) {
    val resources = LocalResources.current
    SwitchDialog(
        stringResource(R.string.recognition_turn_on_question, album.title),
        model, R.string.recognition_confirm_on, onClose,
        onConfirm = {
            model.mutations.run(onClose, message = resources.getString(R.string.recognition_is_on)) {
                model.switchRecognition(true)
                false
            }
        },
    ) {
        Text(stringResource(R.string.recognition_turn_on_text))
        Point(R.string.recognition_where, R.string.recognition_where_text)
        Point(R.string.recognition_stored, R.string.recognition_stored_text)
        Point(R.string.recognition_elsewhere, R.string.recognition_elsewhere_text)
        Point(R.string.recognition_who, R.string.recognition_who_text)
        Point(R.string.recognition_removal, R.string.recognition_removal_text)
        Text(stringResource(R.string.recognition_personal))
    }
}

@Composable
fun TurnOffDialog(model: AlbumViewModel, album: Album, onClose: () -> Unit) {
    val resources = LocalResources.current
    SwitchDialog(
        stringResource(R.string.recognition_turn_off_question),
        model, R.string.recognition_confirm_off, onClose,
        onConfirm = {
            model.mutations.run(
                onClose,
                message = resources.getString(R.string.recognition_is_off),
                pendingMessage = resources.getString(R.string.recognition_is_off_pending),
            ) { model.switchRecognition(false).cleanupPending }
        },
    ) {
        Text(stringResource(R.string.recognition_turn_off_text, album.title))
    }
}

/** Asks before an Admin turns something on or off for the whole album. */
@Composable
internal fun SwitchDialog(
    title: String,
    model: AlbumViewModel,
    @StringRes confirm: Int,
    onClose: () -> Unit,
    onConfirm: () -> Unit,
    text: @Composable () -> Unit,
) {
    val state = model.mutations.state.collectAsStateWithLifecycle().value
    fun close() {
        if (state.busy) return
        model.mutations.clear()
        onClose()
    }
    AlertDialog(
        onDismissRequest = ::close,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                text()
                MutationMessage(model.mutations)
            }
        },
        confirmButton = { Button(onConfirm, enabled = !state.busy) { Text(stringResource(confirm)) } },
        dismissButton = { TextButton(::close, enabled = !state.busy) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
internal fun Point(@StringRes title: Int, @StringRes text: Int) {
    Column {
        Text(stringResource(title), color = palette.text, fontWeight = FontWeight.SemiBold)
        Text(stringResource(text))
    }
}

/**
 * Asks who the faces of [RecognitionController.review] are. The user can take out those of other people first.
 *
 * @param photos those of the album, for their names.
 * @param names the people who are already tagged in the album.
 * @param offers people of other albums, who can be connected.
 */
@Composable
fun ReviewDialog(
    recognition: RecognitionController,
    albumId: String,
    photos: List<Photo>,
    names: List<String>,
    nameLength: Int,
    images: ImageLoader,
    attempt: Int,
    offers: List<Offer> = emptyList(),
) {
    val bundle = recognition.review ?: return
    val guess = bundle.person
    var name by remember(bundle) { mutableStateOf(guess?.name.orEmpty()) }
    var other by remember(bundle) { mutableStateOf<Offer?>(null) }
    var chosen by remember(bundle) { mutableStateOf(bundle.faces.mapTo(mutableSetOf<FaceKey>(), OpenFace::key).toSet()) }
    var isNameMissing by remember(bundle) { mutableStateOf(false) }
    var isNoneChosen by remember(bundle) { mutableStateOf(false) }
    val byId = remember(photos) { photos.associateBy { it.id } }
    val isBusy = recognition.isSaving
    fun chosenFaces() = bundle.faces.filter { it.key in chosen }.also { isNoneChosen = it.isEmpty() }
    fun save() {
        val tidy = tidyName(name)
        isNameMissing = tidy.isEmpty()
        if (tidy.isEmpty()) return
        val faces = chosenFaces()
        // The guess is only right for its name. Somebody else is not connected.
        val from = bundle.from?.takeIf { isSamePerson(tidy, it.name) }
        if (faces.isNotEmpty()) recognition.name(faces, tidy, other?.place ?: from?.place)
    }
    AlertDialog(
        onDismissRequest = recognition::closeReview,
        title = { Text(if (guess != null) stringResource(R.string.recognition_review_guess, guess.name) else stringResource(R.string.recognition_review)) },
        text = {
            LazyVerticalGrid(
                GridCells.Adaptive(72.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "name", span = { GridItemSpan(maxLineSpan) }) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (guess != null) Text(stringResource(R.string.recognition_review_guess_about))
                        bundle.from?.let { Text(stringResource(R.string.recognition_review_from, it.name, it.albumTitle)) }
                        if (bundle.faces.size == 1) {
                            val face = bundle.faces.single()
                            val label = stringResource(R.string.recognition_face_in, byId[face.key.photoId]?.spokenName().orEmpty())
                            FaceImage(
                                albumId, face.photo, images, attempt,
                                Modifier.align(Alignment.CenterHorizontally).size(128.dp).semantics { contentDescription = label },
                            )
                        }
                        PersonField(
                            name, names, guess?.name, nameLength, isNameMissing, isBusy,
                            onName = { typed, offer ->
                                name = typed
                                other = offer
                                isNameMissing = false
                            },
                            onDone = ::save,
                            offers, other,
                        )
                        recognition.problem?.let { ErrorText(it.text()) }
                        if (isNoneChosen) ErrorText(stringResource(R.string.recognition_none_selected))
                        if (bundle.faces.size > 1) {
                            Selected(chosen.size, bundle.faces.size, isBusy) { isAll ->
                                chosen = if (isAll) bundle.faces.mapTo(mutableSetOf(), OpenFace::key) else emptySet()
                                isNoneChosen = false
                            }
                        }
                    }
                }
                if (bundle.faces.size > 1) {
                    items(bundle.faces, key = { it.key.id }) { face ->
                        FaceChoice(
                            face, albumId, byId[face.key.photoId]?.spokenName().orEmpty(), images, attempt,
                            isChosen = face.key in chosen, isBusy,
                        ) { isChosen ->
                            chosen = if (isChosen) chosen + face.key else chosen - face.key
                            isNoneChosen = false
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(::save, enabled = !isBusy) { Text(stringResource(if (guess != null) R.string.recognition_confirm else R.string.save)) }
        },
        dismissButton = {
            TextButton(recognition::closeReview, enabled = !isBusy) { Text(stringResource(R.string.cancel)) }
            if (guess != null) {
                TextButton(
                    { chosenFaces().let { if (it.isNotEmpty()) recognition.reject(it, guess) } },
                    enabled = !isBusy,
                ) { Text(stringResource(R.string.recognition_not, guess.name)) }
            }
        },
    )
}

/**
 * Asks for the name of somebody, with the people of this album and of others who fit.
 *
 * @param guess the name that was there before the user typed.
 * @param onName gets what the user typed or chose, and the offer that it belongs to.
 * @param chosen the offer that the user has chosen.
 */
@Composable
internal fun PersonField(
    name: String,
    names: List<String>,
    guess: String?,
    nameLength: Int,
    isMissing: Boolean,
    isBusy: Boolean,
    onName: (String, Offer?) -> Unit,
    onDone: () -> Unit,
    offers: List<Offer> = emptyList(),
    chosen: Offer? = null,
) {
    Column(Modifier.fillMaxWidth()) {
        OutlinedTextField(
            name,
            // Never leaves half of a character at the end.
            { onName(it.take(nameLength).dropLastWhile(Char::isHighSurrogate), null) },
            Modifier.fillMaxWidth(),
            readOnly = isBusy,
            label = { Text(stringResource(R.string.profile_name)) },
            supportingText = if (!isMissing) null else ({ Text(stringResource(R.string.face_no_name), Modifier.announced()) }),
            isError = isMissing,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions { onDone() },
            singleLine = true,
        )
        val typed = tidyName(name)
        // The guess is only a start. The user sees the other people without deleting it first.
        val search = if (guess != null && isSamePerson(typed, guess)) "" else typed
        val others = remember(names, typed, search) { suggestTags(names, names.filter { isSamePerson(it, typed) }, search) }
        if (others.isNotEmpty()) {
            MutedText(stringResource(R.string.face_suggestions), Modifier.padding(top = 8.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                others.forEach { other -> SuggestionChip({ onName(other, null) }, { Text(other) }, enabled = !isBusy) }
            }
        }
        OfferChips(
            remember(offers, name, guess) { suggestOffers(offers, name, guess) }, !isBusy,
            onChoose = { onName(it.name, it) }, isMarking = true, chosen,
        )
    }
}

/** @param onAll gets whether all faces or none should be chosen. */
@Composable
private fun Selected(count: Int, total: Int, isBusy: Boolean, onAll: (Boolean) -> Unit) {
    Column {
        Text(stringResource(R.string.recognition_take_out), color = palette.text, fontWeight = FontWeight.SemiBold)
        FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.recognition_selected, count, pluralStringResource(R.plurals.faces, total, total)),
                Modifier.announced(),
            )
            val isAll = count == total
            QuietButton(
                stringResource(if (isAll) R.string.recognition_select_none else R.string.recognition_select_all),
                { onAll(!isAll) },
                enabled = !isBusy,
            )
        }
    }
}

@Composable
private fun FaceChoice(
    face: OpenFace,
    albumId: String,
    photo: String,
    images: ImageLoader,
    attempt: Int,
    isChosen: Boolean,
    isBusy: Boolean,
    onChoose: (Boolean) -> Unit,
) {
    val label = stringResource(R.string.recognition_face_in, photo)
    Box(
        Modifier
            .clip(CircleShape)
            .toggleable(isChosen, enabled = !isBusy, role = Role.Checkbox, onValueChange = onChoose)
            .semantics { contentDescription = label },
        Alignment.BottomEnd,
    ) {
        FaceImage(albumId, face.photo, images, attempt, Modifier.size(72.dp).alpha(if (isChosen) 1f else 0.4f))
        if (isChosen) {
            CompositionLocalProvider(LocalContentColor provides palette.onAccent) {
                Box(Modifier.clip(CircleShape).background(palette.accent).padding(4.dp)) { AppSymbol(R.drawable.check, size = 16.dp) }
            }
        }
    }
}

/** Tells what became of the last answer. Only what needs more words than a passing message gets a dialog. */
@Composable
fun AnswerMessage(recognition: RecognitionController) {
    val context = LocalContext.current
    val answer = recognition.answer ?: return
    val text = answer.text(LocalResources.current)
    if (answer.skipped.isEmpty() && answer.notConnected == null) {
        LaunchedEffect(answer) {
            context.tell(text)
            recognition.clear()
        }
    } else {
        AlertDialog(
            onDismissRequest = recognition::clear,
            text = { Text(text) },
            confirmButton = { TextButton(recognition::clear) { Text(stringResource(R.string.close)) } },
        )
    }
}

private fun FaceAnswer.text(resources: Resources): String {
    fun faces(count: Int) = resources.getQuantityString(R.plurals.faces, count, count)
    val sentences = skipped.map { (reason, count) ->
        val text = when (reason) {
            FaceRecognition.TAKEN -> R.string.recognition_skipped_taken
            FaceRecognition.FORBIDDEN -> R.string.recognition_skipped_forbidden
            FaceRecognition.FULL -> R.string.recognition_skipped_full
            FaceRecognition.GONE -> R.string.recognition_skipped_gone
            else -> R.string.recognition_skipped
        }
        resources.getString(text, faces(count))
    }
    val result = resources.getString(if (isNamed) R.string.recognition_named else R.string.recognition_rejected, faces(done), name)
    if (notConnected != null) {
        val refusal = resources.getString(R.string.recognition_not_connected, name, notConnected.text(resources))
        return (listOf(refusal) + sentences).joinToString(" ")
    }
    return (listOfNotNull(result.takeIf { done > 0 }) + sentences).joinToString(" ")
}
