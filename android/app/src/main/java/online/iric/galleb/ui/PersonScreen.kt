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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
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
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role as AlbumRole
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.gallery.tidyName

private enum class PersonChange { Rename, Merge, Connect, Separate, Delete, Correct, Untag }

/**
 * The photos of one tagged person in all albums that the user can open, the oldest first.
 *
 * @param photos all of the album.
 * @param onPerson shows somebody else instead.
 * @param onPersonElsewhere the same for somebody of another album.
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
    onPersonElsewhere: (PersonPlace) -> Unit,
    onBack: () -> Unit,
) {
    val shownPerson = remember(model, personId) { model.photos.person(personId) }
    val loader = shownPerson.page
    val load by loader.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(loader) {
        loader.refresh()
        onStopOrDispose { }
    }
    BackHandler(onBack = onBack)
    val person = load.data?.person
    val parts = remember(person, album) { person?.parts(album).orEmpty() }
    val name = person?.connected?.name ?: person?.name
    val knownName = remember(model, personId) { model.people.state.value.data?.find { it.id == personId }?.name }
    val isMissing = (load.problem as? Problem.Failed)?.status == 404
    val latest = remember(load.data, parts, photos, album) {
        parts.flatMap { part ->
            val ids = part.photoIds.toSet()
            val all = if (part.albumId == album.id) photos else load.data?.others?.get(part.albumId)?.photos.orEmpty()
            all.filter { it.id in ids }
        }
    }
    val known = remember(latest) { latest.associateBy { it.id } }
    val found = rememberArranged(latest)
    // These stay equal while only details arrive, so the periods are not made again.
    val albums = remember(load.data, album) { load.data?.others.orEmpty().mapValues { it.value.album } + (album.id to album) }
    val places = remember(found, parts, albums) {
        val ids = found.mapTo(mutableSetOf()) { it.id }
        parts.flatMap { part -> part.photoIds.filter { it in ids }.map { it to albums.getValue(part.albumId) } }.toMap()
    }
    val periods = remember(found, places) {
        byPeriod(found, length = 4) { photo -> places[photo.id]?.details?.let { photoDate(photo, it) }?.value }
    }
    val shown = remember(periods) { periods.flatMap { it.items } }
    val rules = album.details?.faces
    val role = album.details?.role
    val canConnect = rules?.connect == true && role?.canEdit == true
    val canCorrect = rules?.connect == true && shown.isNotEmpty() && parts.any { it.mayChange && it.photoCount > 0 }
    var chosen by rememberSaveable(personId) { mutableStateOf<Set<String>?>(null) }
    val selection = remember(chosen, places, canCorrect) {
        if (canCorrect) Selection(chosen?.intersect(places.keys), onChange = { chosen = it }) else Selection(null, null)
    }
    BackHandler(enabled = selection.ids != null) { chosen = null }
    val context = LocalContext.current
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
        val items = shown.map { item -> places.getValue(item.id).let { Favorite(known[item.id] ?: item, it.id, it.title) } }
        val elsewhere = PhotosElsewhere(items, places, shownPerson).takeIf { places.values.any { it.id != album.id } }
        if (name != null) onOpen(photo, PersonPhotos(name, places.keys, elsewhere), asSlideshow)
    }

    GalleryPage(
        onRefresh = {
            model.page.refresh()
            loader.refresh()
        },
        state = place.grid,
        isLoaded = person != null,
        grid = if (canCorrect) Modifier.dragSelection(place, selection) else Modifier,
        bar = {
            val ids = selection.ids
            if (ids == null) {
                PageBar(header)
            } else {
                val actions = SelectionActions(
                    onCorrect = { change = PersonChange.Correct },
                    onUntag = { change = PersonChange.Untag },
                )
                SelectionBar(ids.size, actions, onDone = { chosen = null })
            }
        },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.faces_back), onBack)
            PageTitle(
                name ?: if (isMissing) stringResource(R.string.person_missing_title) else knownName ?: stringResource(R.string.tab_faces),
                Modifier.padding(top = 8.dp, bottom = 8.dp),
            )
            if (person != null) {
                PersonFacts(person, name.orEmpty(), shown.size, places.values.map { it.id }.toSet(), album)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    if (shown.size > 1) LinkButton(stringResource(R.string.slideshow), { open(shown.first(), asSlideshow = true) })
                    val isAdmin = role == AlbumRole.Admin
                    if (isAdmin) LinkButton(stringResource(R.string.person_rename), { change = PersonChange.Rename })
                    if (isAdmin || canConnect) LinkButton(stringResource(R.string.person_merge), { ask(PersonChange.Merge) })
                    if (canConnect) LinkButton(stringResource(R.string.person_connect), { change = PersonChange.Connect })
                    if (canConnect && parts.size > 1 && parts.all { it.mayChange }) {
                        LinkButton(stringResource(R.string.person_separate), { ask(PersonChange.Separate) })
                    }
                    if (isAdmin) LinkButton(stringResource(R.string.person_delete), { ask(PersonChange.Delete) })
                }
                if (canCorrect) PhotoToolbar(periods, gallery.views, selection, onJump = place::showMonth)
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
                (person.connected?.photoCount ?: person.photoCount) == 0 -> EmptyState(stringResource(R.string.person_all_in_bin))
            }
        },
    ) { width ->
        val views = gallery.views
        val size = views.photoSize * if (width < 600.dp) 0.6f else 1f
        val lines = remember(periods, width, size, views.squarePhotos) {
            photoLines(periods, width.value, size, views.squarePhotos, PHOTO_GAP.value)
        }
        place.Follow(lines)
        place.LoadDetails(lines, model.photos.nearby)
        // The same one for as long as possible, because the headings go through all photos of their year with it.
        val albumOf = remember(places, album) { { photo: Photo -> places[photo.id] ?: album } }
        val content: LazyGridScope.() -> Unit = {
            photos(
                lines, albumOf, gallery.images, load.attempt, views, selection, byYear = true,
                current = { known[it.id] ?: it },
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
    /** Shows who is left after photos changed, who may have no photos in this album any more. */
    fun onCorrected(result: CorrectionResult) {
        chosen = null
        change = null
        val next = result.next
        if (next?.place == PersonPlace(album.id, person.id)) return
        model.photos.forgetPerson()
        if (next == null) {
            onBack()
            return
        }
        model.mutations.state.value.message?.let { context.tell(it) }
        if (next.albumId == album.id) onPerson(next.id) else onPersonElsewhere(next.place)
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
        PersonChange.Connect -> ConnectDialog(model, gallery, album, person, ::close, onConnected = { change = null })
        PersonChange.Separate -> SeparateDialog(model, gallery, parts, ::close, onSeparated = { change = null })
        PersonChange.Correct -> CorrectDialog(
            model, name.orEmpty(), parts, selection.ids.orEmpty(), rules?.nameLength ?: Int.MAX_VALUE, ::close, ::onCorrected,
        )
        PersonChange.Untag -> UntagDialog(model, name.orEmpty(), parts, selection.ids.orEmpty(), ::close, ::onCorrected)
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

/** How many photos there are and in which albums, and what the person is called there. */
@Composable
private fun PersonFacts(person: Person, name: String, photoCount: Int, albumIds: Set<String>, album: Album) {
    val people = person.connected?.people.orEmpty()
    val titles = people.filter { it.albumId in albumIds }.map { it.albumTitle }.ifEmpty { listOf(album.title) }
    val others = people.filter { !isSamePerson(it.name, name) }.map { stringResource(R.string.person_in_album, it.name, it.albumTitle) }
    MutedText(
        joinFacts(
            photoCount(photoCount),
            if (titles.size > 3) pluralStringResource(R.plurals.album_count, titles.size, titles.size) else titles.joinToString(", "),
            if (others.isEmpty()) null else stringResource(R.string.person_also, others.joinToString(", ")),
        ),
    )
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

/** One of several people to choose from. */
@Composable
internal fun PersonChoice(
    name: String, detail: String, isChosen: Boolean, enabled: Boolean, onChoose: () -> Unit, face: @Composable (Modifier) -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .selectable(isChosen, enabled = enabled, role = Role.RadioButton, onClick = onChoose)
            .padding(vertical = 4.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        RadioButton(isChosen, onClick = null, Modifier.padding(start = 4.dp))
        face(Modifier.size(48.dp))
        Column(Modifier.weight(1f)) {
            Text(name, fontWeight = FontWeight.SemiBold)
            MutedText(detail)
        }
    }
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
                            PersonChoice(
                                other.name, other.presence(), other.id == chosenId, !state.busy, { chosenId = other.id },
                            ) { FaceImage(album.id, other.face, gallery.images, people.attempt, it) }
                        }
                    }
                    val count = photoCount(person.photoCount)
                    val effect = if (chosen == null) {
                        stringResource(R.string.person_merge_photos, person.name, count)
                    } else {
                        listOfNotNull(
                            stringResource(R.string.person_merge_text, count, person.name, chosen.name),
                            if (withBin) stringResource(R.string.person_merge_bin) else null,
                            stringResource(R.string.person_merge_undo),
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
