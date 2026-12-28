package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role as AlbumRole
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.gallery.tidyName

private enum class PersonChange { Rename, Merge, Delete }

/**
 * The photos of one tagged person, the oldest first.
 *
 * @param photos all of the album.
 * @param onPerson shows somebody else instead.
 */
@Composable
fun PersonScreen(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    personId: String,
    place: PhotoPlace,
    header: Header,
    onOpen: (Photo, PersonPhotos, asSlideshow: Boolean) -> Unit,
    onPerson: (personId: String) -> Unit,
    onBack: () -> Unit,
) {
    val loader = remember(model, personId) { model.person(personId) }
    val load by loader.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(loader) {
        loader.refresh()
        onStopOrDispose { }
    }
    BackHandler(onBack = onBack)
    val person = load.data
    val knownName = remember(model, personId) { model.people.state.value.data?.find { it.id == personId }?.name }
    val isMissing = (load.problem as? Problem.Failed)?.status == 404
    val periods = remember(person, photos) {
        val ids = person?.photoIds.orEmpty().toSet()
        byPeriod(photos.filter { it.id in ids }) { photo -> album.details?.let { photoDate(photo, it) }?.value }
    }
    val shown = remember(periods) { periods.flatMap { it.items } }
    var change by rememberSaveable(personId) { mutableStateOf<PersonChange?>(null) }
    var isAsking by remember { mutableStateOf(false) }
    var othersProblem by remember(personId) { mutableStateOf<Problem?>(null) }
    val scope = rememberCoroutineScope()

    /** The question tells how many photos are affected at this moment. */
    fun ask(question: PersonChange) {
        if (isAsking) return
        isAsking = true
        othersProblem = null
        scope.launch {
            try {
                loader.reload().join()
                if (loader.state.value.problem != null) return@launch
                if (question == PersonChange.Merge) {
                    model.people.reload().join()
                    othersProblem = model.people.state.value.problem
                }
                if (othersProblem == null) change = question
            } finally {
                isAsking = false
            }
        }
    }

    fun open(photo: Photo, asSlideshow: Boolean) {
        if (person != null) onOpen(photo, PersonPhotos(person.name, shown.map { it.id }.toSet()), asSlideshow)
    }

    GalleryPage(
        onRefresh = {
            model.page.refresh()
            loader.refresh()
        },
        state = place.grid,
        isLoaded = person != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.faces_back), onBack)
            PageTitle(
                person?.name ?: if (isMissing) stringResource(R.string.person_missing_title) else knownName ?: stringResource(R.string.tab_faces),
                Modifier.padding(top = 8.dp, bottom = 8.dp),
            )
            if (person != null) {
                MutedText(joinFacts(photoCount(shown.size), album.title))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    if (shown.size > 1) LinkButton(stringResource(R.string.slideshow), { open(shown.first(), asSlideshow = true) })
                    if (album.details?.role == AlbumRole.Admin) {
                        LinkButton(stringResource(R.string.person_rename), { change = PersonChange.Rename })
                        LinkButton(stringResource(R.string.person_merge), { ask(PersonChange.Merge) })
                        LinkButton(stringResource(R.string.person_delete), { ask(PersonChange.Delete) })
                    }
                }
            }
            if (change == null) MutationMessage(model.mutations)
            val problem = load.problem ?: othersProblem
            when {
                isMissing -> EmptyState(stringResource(R.string.person_missing))
                problem != null -> ProblemMessage(
                    problem,
                    onRetry = {
                        othersProblem = null
                        loader.refresh()
                    },
                    header.onSignOut,
                )
                person == null -> EmptyBox(stringResource(R.string.loading_gallery))
                person.photoCount == 0 -> EmptyState(stringResource(R.string.person_all_in_bin))
            }
        },
    ) { width ->
        val views = gallery.views
        val size = views.photoSize * if (width < 600.dp) 0.6f else 1f
        val lines = remember(periods, width, size, views.squarePhotos) {
            photoLines(periods, width.value, size, views.squarePhotos, PHOTO_GAP.value)
        }
        place.Follow(lines)
        val content: LazyGridScope.() -> Unit = {
            photos(
                lines, { album }, gallery.images, load.attempt, views, Selection(null, null),
                onOpen = { open(it, asSlideshow = false) },
            )
        }
        content
    }

    if (person == null) return
    fun close() {
        change = null
        model.mutations.clear()
    }
    val withBin = (album.details?.binDays ?: 0) > 0
    when (change) {
        PersonChange.Rename -> RenameDialog(model, person, album.details?.faces?.nameLength ?: Int.MAX_VALUE, ::close, onRenamed = { change = null })
        PersonChange.Merge -> MergeDialog(
            model, gallery, album, person, withBin, ::close,
            onMerged = {
                change = null
                onPerson(it.id)
            },
        )
        PersonChange.Delete -> {
            val message = stringResource(R.string.person_deleted, person.name)
            LaunchedEffect(model) { model.mutations.clear() }
            ConfirmDeletion(
                stringResource(R.string.person_delete_question), model.mutations, ::close, gallery.isDemo,
                text = stringResource(
                    if (withBin) R.string.person_delete_text_bin else R.string.person_delete_text,
                    person.name, photoCount(person.photoCount),
                ),
                isPermanent = false,
                confirm = R.string.person_delete,
            ) {
                model.mutations.run(
                    onSuccess = {
                        change = null
                        onBack()
                    },
                    message,
                ) {
                    model.removePerson(person.id)
                    false
                }
            }
        }
        null -> Unit
    }
}

@Composable
private fun RenameDialog(model: AlbumViewModel, person: Person, nameLength: Int, onClose: () -> Unit, onRenamed: () -> Unit) {
    val mutations = model.mutations
    val state by mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { mutations.clear() }
    // Not the latest one, which may have changed meanwhile.
    val earlier = rememberSaveable { person.name }
    var name by rememberSaveable { mutableStateOf(earlier) }
    val typed = tidyName(name)
    val message = stringResource(R.string.person_renamed, earlier, typed)
    val save = {
        when {
            typed.isEmpty() || state.busy -> Unit
            typed == earlier -> onClose()
            else -> mutations.run(onRenamed, message) {
                model.renamePerson(person.id, typed)
                false
            }
        }
    }
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(R.string.person_rename_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.person_rename_advice))
                OutlinedTextField(
                    name,
                    // Never leaves half of a character at the end.
                    { name = it.take(nameLength).dropLastWhile(Char::isHighSurrogate) },
                    Modifier.fillMaxWidth(),
                    enabled = !state.busy,
                    label = { Text(stringResource(R.string.profile_name)) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions { save() },
                    singleLine = true,
                )
                MutationMessage(mutations)
            }
        },
        confirmButton = { Button(save, enabled = !state.busy && typed.isNotEmpty()) { Text(stringResource(R.string.save)) } },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}

/** Asks who [person] really is, and tells what that changes. */
@Composable
private fun MergeDialog(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    person: Person,
    withBin: Boolean,
    onClose: () -> Unit,
    onMerged: (Person) -> Unit,
) {
    val mutations = model.mutations
    val state by mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { mutations.clear() }
    val people by model.people.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { if (model.people.state.value.data == null) model.people.refresh() }
    val others = people.data?.filter { it.id != person.id }
    var chosenId by rememberSaveable { mutableStateOf<String?>(null) }
    val chosen = others?.find { it.id == chosenId }
    val message = chosen?.let { stringResource(R.string.person_renamed, person.name, it.name) }
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(stringResource(R.string.person_merge_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val problem = people.problem
                if (others == null) {
                    if (problem == null) EmptyBox(stringResource(R.string.face_loading)) else ErrorText(problem.text())
                } else if (others.isEmpty()) {
                    Text(stringResource(R.string.person_merge_nobody))
                } else {
                    Text(stringResource(R.string.person_merge_who, person.name))
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).selectableGroup()) {
                        others.forEach { other ->
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .selectable(other.id == chosenId, enabled = !state.busy, role = Role.RadioButton) { chosenId = other.id }
                                    .padding(vertical = 4.dp),
                                Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                            ) {
                                RadioButton(other.id == chosenId, onClick = null, Modifier.padding(start = 4.dp))
                                FaceImage(album.id, other.face, gallery.images, people.attempt, Modifier.size(48.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(other.name, fontWeight = FontWeight.SemiBold)
                                    MutedText(other.presence())
                                }
                            }
                        }
                    }
                    val count = photoCount(person.photoCount)
                    val effect = if (chosen == null) {
                        stringResource(R.string.person_merge_photos, person.name, count)
                    } else {
                        listOfNotNull(
                            stringResource(R.string.person_merge_text, count, person.name, chosen.name),
                            if (withBin) stringResource(R.string.person_merge_bin) else null,
                            stringResource(R.string.cannot_be_undone),
                        ).joinToString(" ")
                    }
                    Text(effect, Modifier.announced())
                }
                MutationMessage(mutations)
            }
        },
        confirmButton = {
            if (others?.isEmpty() != true) {
                Button(
                    enabled = !state.busy && chosen != null,
                    onClick = {
                        if (chosen != null) mutations.run(onSuccess = { onMerged(chosen) }, message) {
                            model.mergePerson(person.id, chosen.id)
                            false
                        }
                    },
                ) { Text(stringResource(R.string.person_merge)) }
            }
        },
        dismissButton = {
            TextButton(enabled = !state.busy, onClick = onClose) {
                Text(stringResource(if (others?.isEmpty() == true) R.string.close else R.string.cancel))
            }
        },
    )
}
