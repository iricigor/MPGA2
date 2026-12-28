package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.ConnectedPerson
import online.iric.galleb.gallery.NewName
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.tidyName

/** With more people than this, the user can search among them. */
private const val FILTER_FROM = 8

private val PersonPlace.key get() = "$albumId/$personId"

/** The people that the user can choose from: those with the same name first, and only those who fit [search], except for the [chosen] one. */
internal fun choices(offers: List<Offer>, name: String, search: String, chosen: Offer?): List<Offer> {
    val wanted = tidyName(search)
    fun fits(text: String) = text.contains(wanted, ignoreCase = true)
    return offers
        .filter { it == chosen || fits(it.name) || it.albums.any(::fits) }
        .sortedByDescending { isSamePerson(it.name, name) }
}

/** @param onSave null when there is nothing to save. */
@Composable
private fun PersonDialog(
    model: AlbumViewModel,
    @StringRes title: Int,
    @StringRes save: Int,
    onClose: () -> Unit,
    onSave: (() -> Unit)?,
    isReady: Boolean = true,
    content: @Composable ColumnScope.(isBusy: Boolean) -> Unit,
) {
    val state by model.mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.mutations.clear() }
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                content(state.busy)
                MutationMessage(model.mutations)
            }
        },
        confirmButton = {
            if (onSave != null) Button(onSave, enabled = !state.busy && isReady) { Text(stringResource(save)) }
        },
        dismissButton = {
            TextButton(onClose, enabled = !state.busy) { Text(stringResource(if (onSave == null) R.string.close else R.string.cancel)) }
        },
    )
}

/** Asks who of another album is the same as [person]. */
@Composable
internal fun ConnectDialog(
    model: AlbumViewModel, gallery: GalleryViewModel, album: Album, person: Person, onClose: () -> Unit, onConnected: () -> Unit,
) {
    val loader = remember(model, person.id) { model.offersFor(person.id) }
    val load by loader.state.collectAsStateWithLifecycle()
    LaunchedEffect(loader) { loader.refresh() }
    val offers = load.data
    var chosenKey by rememberSaveable { mutableStateOf<String?>(null) }
    var search by rememberSaveable { mutableStateOf("") }
    val chosen = offers?.find { it.place.key == chosenKey }
    val message = chosen?.let { stringResource(R.string.person_connected, person.name, it.name, it.albums.joinToString(", ")) }
    PersonDialog(
        model, R.string.person_connect, R.string.person_connect_save, onClose,
        onSave = if (offers?.isEmpty() == true) null else ({
            if (chosen != null) model.mutations.run(onConnected, message) {
                model.joinPerson(person.id, chosen.place)
                false
            }
        }),
        isReady = chosen != null,
    ) { isBusy ->
        val problem = load.problem
        when {
            offers == null -> if (problem == null) EmptyBox(stringResource(R.string.face_loading)) else ErrorText(problem.text())
            offers.isEmpty() -> Text(stringResource(R.string.person_connect_nobody))
            else -> LazyColumn(Modifier.weight(1f, fill = false).selectableGroup()) {
                item { Text(stringResource(R.string.person_connect_text, person.name, album.title)) }
                if (offers.size > FILTER_FROM) item {
                    OutlinedTextField(
                        search, { search = it }, Modifier.fillMaxWidth(),
                        enabled = !isBusy,
                        label = { Text(stringResource(R.string.person_connect_filter)) },
                        singleLine = true,
                    )
                }
                item { Text(stringResource(R.string.person_connect_people), fontWeight = FontWeight.SemiBold) }
                items(choices(offers, person.name, search, chosen), key = { it.place.key }) { offer ->
                    PersonChoice(offer.name, listed(offer.albums), offer == chosen, !isBusy, { chosenKey = offer.place.key }) {
                        FaceImage(offer.albumId, offer.face, gallery.images, load.attempt, it)
                    }
                }
            }
        }
    }
}

/** Asks who of the connected [parts] is somebody else. The first is the one whose page is open. */
@Composable
internal fun SeparateDialog(
    model: AlbumViewModel, gallery: GalleryViewModel, parts: List<ConnectedPerson>, onClose: () -> Unit, onSeparated: () -> Unit,
) {
    var chosenKey by rememberSaveable { mutableStateOf<String?>(null) }
    val isPair = parts.size == 2
    val chosen = if (isPair) parts.first() else parts.find { it.place.key == chosenKey }
    val message = chosen?.let { stringResource(R.string.person_separated, it.name, it.albumTitle) }
    PersonDialog(
        model, R.string.person_separate, R.string.person_separate_save, onClose,
        onSave = {
            if (chosen != null) model.mutations.run(onSeparated, message) {
                model.separatePerson(chosen.place)
                false
            }
        },
        isReady = chosen != null,
    ) { isBusy ->
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
            if (isPair) {
                val (one, other) = parts
                Text(stringResource(R.string.person_separate_two, one.name, one.albumTitle, other.name, other.albumTitle))
            } else {
                Text(stringResource(R.string.person_separate_who))
                Column(Modifier.selectableGroup()) {
                    parts.forEach { part ->
                        PersonChoice(part.name, part.albumTitle, part == chosen, !isBusy, { chosenKey = part.place.key }) {
                            FaceImage(part.albumId, part.face, gallery.images, attempt = 0, it)
                        }
                    }
                }
            }
            Text(stringResource(R.string.person_separate_text))
        }
    }
}

/** Asks who is in the photos instead of the person of [parts]. */
@Composable
internal fun CorrectDialog(
    model: AlbumViewModel,
    name: String,
    parts: List<ConnectedPerson>,
    photoIds: Set<String>,
    nameLength: Int,
    onClose: () -> Unit,
    onCorrected: (CorrectionResult) -> Unit,
) {
    // Stays the same while the photos change.
    val count = rememberSaveable { photoIds.size }
    var typed by rememberSaveable { mutableStateOf("") }
    var offer by remember { mutableStateOf<Offer?>(null) }
    var isMissing by remember { mutableStateOf(false) }
    val help by produceState(NameHelp(emptyList(), emptyList()), model) {
        value = model.namesInsteadOf(parts.filter { part -> part.mayChange && part.photoIds.any { it in photoIds } })
    }
    val change = rememberCorrection(model, name, parts, photoIds, onCorrected)
    val save = {
        val to = tidyName(typed)
        isMissing = to.isEmpty()
        if (!isMissing) change(NewName(to, offer?.place))
    }
    PersonDialog(model, R.string.person_correct, R.string.save, onClose, save) { isBusy ->
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
            Text(pluralStringResource(R.plurals.person_correct_text, count, count, name))
            PersonField(
                typed, help.names, guess = null, nameLength, isMissing, isBusy,
                onName = { text, chosen ->
                    typed = text
                    offer = chosen
                    isMissing = false
                },
                onDone = save, help.offers, offer,
            )
        }
    }
}

/** Asks before the person of [parts] is taken off photos. */
@Composable
internal fun UntagDialog(
    model: AlbumViewModel,
    name: String,
    parts: List<ConnectedPerson>,
    photoIds: Set<String>,
    onClose: () -> Unit,
    onCorrected: (CorrectionResult) -> Unit,
) {
    val count = rememberSaveable { photoIds.size }
    val change = rememberCorrection(model, name, parts, photoIds, onCorrected)
    PersonDialog(model, R.string.person_untag, R.string.person_untag_save, onClose, onSave = { change(null) }) {
        Text(stringResource(R.string.person_untag_text, name, photoCount(count)))
    }
}

@Composable
private fun rememberCorrection(
    model: AlbumViewModel, name: String, parts: List<ConnectedPerson>, photoIds: Set<String>, onCorrected: (CorrectionResult) -> Unit,
): (NewName?) -> Unit {
    val resources = LocalResources.current
    return { to ->
        var result: CorrectionResult? = null
        model.mutations.run(
            onSuccess = { result?.let(onCorrected) },
            messageOf = { result?.text(resources, name, to?.name) },
        ) {
            result = model.correctPerson(parts, photoIds, to)
            false
        }
    }
}
