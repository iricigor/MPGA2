package online.iric.galleb.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.Collator
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.SearchFilter
import online.iric.galleb.gallery.SearchQuery
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.photoDate

/** So many albums are shown before the photos, unless the user wants all of them. */
private const val ALBUMS_AT_ONCE = 6

/**
 * Finds photos in all albums of the user.
 *
 * @param albumId the album to begin with, or null for all of them.
 */
@Composable
fun SearchScreen(
    gallery: GalleryViewModel,
    header: Header,
    albumId: String?,
    onAlbum: (albumId: String, photoId: String?) -> Unit,
    onBack: () -> Unit,
) {
    val search = gallery.search
    val known by search.state.collectAsStateWithLifecycle()
    val albums by gallery.listing.collectAsStateWithLifecycle()
    val favorites by gallery.favorites.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(gallery) {
        // The albums tell the dates of photos that have none.
        if (gallery.albums.state.value.data == null) gallery.albums.refresh()
        onStopOrDispose { }
    }
    // Other pages may search for something else meanwhile, and Android may remove the app from memory.
    var saved by rememberSaveable { mutableStateOf<String?>(null) }
    val first = remember { saved?.let { Json.decodeFromString(it) } ?: SearchQuery(albumId = albumId.orEmpty()) }
    var isShown by remember { mutableStateOf(false) }
    var isFieldWanted by remember { mutableStateOf(saved == null) }
    LaunchedEffect(search) {
        search.show(first, isNew = saved == null)
        isShown = true
        search.state.collect { saved = Json.encodeToString(it.query) }
    }
    val state = if (isShown || saved != null && known.query == first) known else SearchState(query = first, isRunning = true)
    // Without any album left the whole gallery is closed, which only the list of albums finds out.
    val hasNoAccess = state.problem == Problem.NoAccess
    LaunchedEffect(hasNoAccess) { if (hasNoAccess) gallery.albums.refresh() }

    val guesses by gallery.guesses.state.collectAsStateWithLifecycle()
    val guessedAlbumId = state.query.albumId
    val canGuess = state.query.text.isNotEmpty() && albums.data.orEmpty().any {
        it.details?.photoSearch?.on == true && (guessedAlbumId.isEmpty() || it.id == guessedAlbumId)
    }
    // A photo cannot show who added it or when, so all other filters leave nothing to guess.
    val isFiltered = canGuess && state.query.filters.any { it != SearchFilter.Album }
    val guessedText = if (canGuess && !isFiltered) state.query.text else ""
    LaunchedEffect(guessedText, guessedAlbumId, isShown) { if (isShown) gallery.guesses.follow(guessedText, guessedAlbumId) }

    var viewedId by rememberSaveable { mutableStateOf<String?>(null) }
    var viewedGuessId by rememberSaveable { mutableStateOf<String?>(null) }
    // The guess to return to from the viewer.
    var lastGuessId by remember { mutableStateOf<String?>(null) }
    // The page waits for its photos only once. Results that go later must not take the focus from the search field.
    var isRestored by remember { mutableStateOf(false) }
    var startsSlideshow by rememberSaveable { mutableStateOf(false) }
    var isFiltering by rememberSaveable { mutableStateOf(false) }
    val place = rememberPhotoPlace()
    val places = remember(state.photos, albums.data) { placesOf(state.photos, albums.data) }
    val periods = remember(state.photos, places) {
        byPeriod(state.photos.map { it.photo }) { photo -> places.getValue(photo.id).details?.let { photoDate(photo, it) }?.value }
    }
    val photos = remember(periods) { periods.flatMap { it.items } }
    val index = photos.indexOfFirst { it.id == viewedId }
    LaunchedEffect(state.isRunning, index < 0) { if (!state.isRunning && index < 0) viewedId = null }
    val guessPlaces = remember(guesses.photos, albums.data) { placesOf(guesses.photos, albums.data) }
    val guessPhotos = remember(guesses.photos) { guesses.photos.map { it.photo } }
    val matches = remember(guesses.photos) { guesses.photos.associate { it.photo.id to it.match } }
    val guessIndex = guessPhotos.indexOfFirst { it.id == viewedGuessId }
    // Android may have removed the app from memory while a weak match was open.
    val isGuessHidden = guessIndex < 0 && guesses.found.any { it.photo.id == viewedGuessId }
    LaunchedEffect(isGuessHidden) { if (isGuessHidden) gallery.guesses.showWeak() }
    val isGuessGone = guesses.text.isNotEmpty() && !guesses.isRunning && guessIndex < 0 && !isGuessHidden
    LaunchedEffect(isGuessGone) { if (isGuessGone) viewedGuessId = null }
    val openAlbum = { id: String, photoId: String? ->
        search.expectChanges()
        gallery.guesses.expectChanges()
        onAlbum(id, photoId)
    }
    val markFavorite = { photo: Photo, isFavorite: Boolean ->
        search.showFavorite(photo.id, isFavorite)
        gallery.guesses.showFavorite(photo.id, isFavorite)
    }
    if (index >= 0) {
        PhotoAcrossAlbums(
            gallery, state.photos, photos, index, places, startsSlideshow,
            onShow = { shown ->
                viewedId = shown.id
                search.follow(photos.indexOfFirst { it.id == shown.id }, photos.size)
            },
            onClose = {
                place.showPhoto(photos[index].id)
                search.dropUnstarred()
                viewedId = null
            },
            onAlbum = openAlbum,
            onMarked = markFavorite,
        )
        return
    }
    if (guessIndex >= 0) {
        PhotoAcrossAlbums(
            gallery, guesses.photos, guessPhotos, guessIndex, guessPlaces, startsSlideshow = false,
            onShow = { viewedGuessId = it.id },
            onClose = {
                lastGuessId = viewedGuessId
                isRestored = true
                viewedGuessId = null
            },
            onAlbum = openAlbum,
            onMarked = markFavorite,
            collectionName = stringResource(R.string.guesses),
        )
        return
    }
    fun open(photo: Photo, asSlideshow: Boolean) {
        // The results of the query before are about to go.
        if (!state.isCurrent) return
        startsSlideshow = asSlideshow
        viewedId = photo.id
    }

    val resources = LocalResources.current
    val own = remember(albums.data, resources) {
        ownAlbums(albums.data.orEmpty(), resources::albumDateLabel)
            .sortedWith(compareBy(Collator.getInstance()) { it.album.title })
    }
    val query = state.query
    val loader = search.choices(query.albumId)
    val choices by loader.state.collectAsStateWithLifecycle()
    // Android may have kept only the ID of a person, and the label needs the name.
    val needsChoices = isFiltering || query.personId.isNotEmpty()
    LaunchedEffect(loader, needsChoices) { if (needsChoices) loader.refresh() }
    val names = FilterNames(
        resources, own,
        uploader = { id ->
            choices.data?.choices?.uploaders?.find { it.id == id }
                ?: state.photos.firstNotNullOfOrNull { found -> found.photo.uploader?.takeIf { it.id == id } }
        },
        person = { id -> choices.data?.choices?.people?.find { it.id == id } ?: search.person(id) },
    )
    val scope = rememberCoroutineScope()
    val guessesHeading = remember { FocusRequester() }
    LaunchedEffect(photos.isNotEmpty() || !state.isRunning) { if (photos.isNotEmpty() || !state.isRunning) isRestored = true }
    GalleryPage(
        onRefresh = {
            gallery.albums.refresh()
            gallery.guesses.refresh()
            search.refresh()
        },
        state = place.grid,
        isLoaded = isRestored || photos.isNotEmpty(),
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.all_albums), onBack)
            PageTitle(stringResource(R.string.search), Modifier.padding(top = 8.dp, bottom = 12.dp))
            val field = remember { FocusRequester() }
            SearchField(
                search.text, search::type, stringResource(R.string.search_field),
                Modifier.fillMaxWidth().focusRequester(field),
                onSearch = search::submit,
            )
            LaunchedEffect(field) {
                if (isFieldWanted) field.requestFocus()
                isFieldWanted = false
            }
            ActionButton(
                stringResource(R.string.search_filters),
                onClick = { isFiltering = !isFiltering },
                Modifier.padding(vertical = 8.dp).semantics {
                    val toggle = { isFiltering = !isFiltering; true }
                    if (isFiltering) collapse(action = toggle) else expand(action = toggle)
                },
            )
            if (isFiltering) {
                FilterPanel(query, own, names, search, favorites.isAvailable, canFindPeople = own.any { it.details.faces != null })
            }
            FilterLabels(query, names, search)
            val total = own.filter { query.albumId.isEmpty() || it.album.id == query.albumId }.sumOf { it.details.photoCount }
            SearchProgress(state, total)
            if (photos.isNotEmpty() && !isFiltered && guesses.isCurrent && guesses.found.isNotEmpty()) {
                LinkButton(stringResource(R.string.guesses_show), onClick = {
                    scope.launch {
                        place.grid.scrollToItem(place.end + 1)
                        guessesHeading.requestFocus()
                    }
                })
            }
            FoundAlbums(remember(own, query) { matchingAlbums(own, query) }, gallery, albums.attempt) { openAlbum(it, null) }
            if (photos.size > 1) {
                LinkButton(stringResource(R.string.slideshow), onClick = { open(photos.first(), asSlideshow = true) })
            }
            if (photos.isEmpty()) {
                state.problem?.let { ProblemMessage(it, search::retry, header.onSignOut) }
                when {
                    query.isEmpty -> EmptyState(stringResource(R.string.search_idle))
                    state.isComplete && state.isCurrent && state.problem == null -> NothingFound(query, names, search)
                }
            }
        },
    ) { width ->
        val views = gallery.views
        val size = views.photoSize * if (width < 600.dp) 0.6f else 1f
        val lines = remember(periods, width, size, views.squarePhotos) {
            photoLines(periods, width.value, size, views.squarePhotos, PHOTO_GAP.value)
        }
        place.Follow(lines)
        val guessLines = remember(guessPhotos, width, size, views.squarePhotos) {
            photoLines(listOf(Period(null, guessPhotos)), width.value, size, views.squarePhotos, PHOTO_GAP.value)
                .filterIsInstance<PhotoLine.Row>()
        }
        DisposableEffect(guessLines, lastGuessId) {
            val line = guessLines.indexOfFirst { row -> row.photos.any { it.id == lastGuessId } }
            // The guesses follow their heading, which follows the end of the results if there are any.
            if (line >= 0) place.showItem(place.end + (if (lines.isEmpty()) 0 else 1) + 1 + line)
            lastGuessId = null
            onDispose { }
        }
        val content: LazyGridScope.() -> Unit = {
            photos(
                lines, { places.getValue(it.id) }, gallery.images, albums.attempt, views, Selection(null, null),
                onOpen = { open(it, asSlideshow = false) },
            )
            if (lines.isNotEmpty()) item(key = "more") { MoreResults(state, search, header.onSignOut) }
            guesses(guesses, isFiltered, gallery.guesses, guessesHeading) {
                photos(
                    guessLines, { guessPlaces.getValue(it.id) }, gallery.images, albums.attempt, views, Selection(null, null),
                    keyPrefix = "guess:",
                    match = { matches[it.id] },
                    onOpen = { if (guesses.isCurrent) viewedGuessId = it.id },
                )
            }
        }
        content
    }
}

/** The album of each photo, by its ID. */
private fun placesOf(found: List<Favorite>, albums: List<Album>?): Map<String, Album> = found.associate { photo ->
    photo.photo.id to (albums?.find { it.id == photo.albumId } ?: Album(photo.albumId, photo.albumTitle, null))
}

/** @param total how many photos there are to look at. */
@Composable
private fun SearchProgress(state: SearchState, total: Int) {
    if (state.query.isEmpty) return
    val albums = state.photos.distinctBy { it.albumId }.size
    val found = when {
        !state.isCurrent -> ""
        state.photos.isNotEmpty() ->
            pluralStringResource(R.plurals.favorites_from, albums, photoCount(state.photos.size), albums)
        state.isComplete && state.problem == null -> stringResource(R.string.search_nothing)
        else -> ""
    }
    val status = joinFacts(
        if (state.isRunning) stringResource(R.string.search_running) else null,
        if (state.problem != null) stringResource(R.string.search_stopped) else null,
        if (found.isEmpty() || state.isComplete) found else stringResource(R.string.search_so_far, found),
    )
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
        MutedText(status, Modifier.announced())
        if (state.isComplete || total == 0) return@Column
        val checked = minOf(state.checked, total).takeIf { state.isCurrent } ?: 0
        MutedText(pluralStringResource(R.plurals.search_progress, total, checked, total))
        if (state.isRunning) {
            LinearProgressIndicator({ checked.toFloat() / total }, Modifier.fillMaxWidth().padding(top = 8.dp))
        }
    }
}

@Composable
private fun FoundAlbums(albums: List<OwnAlbum>, gallery: GalleryViewModel, attempt: Int, onOpen: (String) -> Unit) {
    if (albums.isEmpty()) return
    var showsAll by rememberSaveable(albums.size) { mutableStateOf(false) }
    Heading(stringResource(R.string.albums_title), 17.sp, Modifier.padding(top = 12.dp, bottom = 4.dp))
    albums.take(if (showsAll) albums.size else ALBUMS_AT_ONCE).forEach { own ->
        AlbumRow(own, gallery.images, attempt, { onOpen(own.album.id) }, Modifier)
    }
    if (!showsAll && albums.size > ALBUMS_AT_ONCE) {
        LinkButton(stringResource(R.string.search_more_albums, albums.size), { showsAll = true })
    }
}

/** Tells what was searched, and how to search for less. */
@Composable
private fun NothingFound(query: SearchQuery, names: FilterNames, search: SearchController) {
    val wanted = joinFacts(
        if (query.text.isEmpty()) null else stringResource(R.string.search_quoted, query.text),
        *query.filters.map { names.of(it, query) }.toTypedArray(),
    )
    EmptyState(stringResource(if (query.albumId.isEmpty()) R.string.searched_all else R.string.searched_album, wanted)) {
        if (query.filters.isEmpty()) {
            ActionButton(stringResource(R.string.search_clear), search::clear)
        } else {
            ActionButton(stringResource(R.string.search_clear_filters), { search.change(SearchQuery::withoutFilters) })
        }
    }
}

/** The end of the results. */
@Composable
private fun MoreResults(state: SearchState, search: SearchController, onSignOut: () -> Unit) {
    val problem = state.problem
    Column(Modifier.fillMaxWidth().padding(top = 20.dp)) {
        when {
            problem != null -> ProblemMessage(problem, search::retry, onSignOut)
            state.isRunning -> MutedText(stringResource(R.string.search_running))
            !state.isComplete -> ActionButton(stringResource(R.string.search_more), search::more)
        }
    }
}
