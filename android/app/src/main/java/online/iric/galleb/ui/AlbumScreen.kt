package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SecondaryScrollableTabRow
import androidx.compose.material3.SecondaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoPlace as LinkedPhoto
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.albumDate
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.gallery.isUncertain
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.recognition.ScanStep
import online.iric.galleb.ui.theme.palette

/**
 * The photos of an album, or the photo that the user is looking at.
 *
 * @param linkedPhoto the ID of the photo to open first.
 * @param startTab the part of the album to show first.
 * @param onPhoto opens a photo in another album.
 */
@Composable
fun AlbumScreen(
    album: AlbumViewModel,
    gallery: GalleryViewModel,
    header: Header,
    menu: MenuState,
    linkedPhoto: String?,
    linkedPerson: String?,
    startTab: AlbumTab,
    onPhoto: (LinkedPhoto) -> Unit,
    onPersonElsewhere: (PersonPlace) -> Unit,
    onAlbum: (albumId: String, photoId: String) -> Unit,
    onSearch: () -> Unit,
    onMap: () -> Unit,
    onCalendar: () -> Unit,
    onBack: () -> Unit,
) {
    val search by gallery.search.state.collectAsStateWithLifecycle()
    val hasOverview by gallery.overview.isAvailable.collectAsStateWithLifecycle()
    val load by album.page.state.collectAsStateWithLifecycle()
    val albumId = load.data?.album?.id
    DisposableEffect(album, gallery, albumId) {
        val id = albumId
        if (id != null) gallery.observeAlbum(id) { album.reload() }
        onDispose { if (id != null) gallery.observeAlbum(id, null) }
    }
    var tab by rememberSaveable { mutableStateOf(startTab) }
    var viewedId by rememberSaveable { mutableStateOf<String?>(null) }
    var linkedId by rememberSaveable { mutableStateOf(linkedPhoto) }
    LifecycleStartEffect(album) {
        album.photos.linkedId = viewedId ?: linkedId
        album.page.refresh()
        if (tab == AlbumTab.Activity) album.activity.refresh()
        if (tab == AlbumTab.Faces) album.people.refresh()
        onStopOrDispose { }
    }
    // Without any album left the whole gallery is closed, which only the list of albums finds out.
    val hasNoAccess = load.problem == Problem.NoAccess
    LaunchedEffect(hasNoAccess) { if (hasNoAccess) gallery.albums.refresh() }

    val page = load.data
    val arranged = rememberArranged(page?.photos.orEmpty())
    val details = page?.album?.details
    val periods = remember(arranged, details) { details?.periods(arranged).orEmpty() }
    val ordered = remember(periods) { periods.flatMap { it.items } }
    val photos = remember(ordered, page) { ordered.map { page?.photo(it.id) ?: it } }
    val isLoaded = page?.photos != null
    DisposableEffect(menu, albumId, periods, isLoaded) {
        if (albumId != null && isLoaded) menu.album = OpenAlbum(albumId, periods.counts())
        onDispose {
            // Another album may have opened before this one was gone.
            if (menu.album?.id == albumId) menu.album = null
        }
    }

    val place = rememberPhotoPlace()
    var startsSlideshow by rememberSaveable { mutableStateOf(false) }
    var tool by rememberSaveable { mutableStateOf<AlbumTool?>(null) }
    var personId by rememberSaveable { mutableStateOf(linkedPerson) }
    val personPlace = key(personId) { rememberPhotoPlace() }
    LaunchedEffect(menu.jump) {
        val jump = menu.jump ?: return@LaunchedEffect
        menu.jump = null
        linkedId = null
        tab = AlbumTab.Photos
        tool = null
        personId = null
        place.showMonth(jump.key)
    }
    val personPhotos = album.personPhotos
    val linked = page?.linked
    val viewed = remember(ordered, personPhotos, linked) {
        when {
            linked != null -> listOf(linked)
            personPhotos == null -> ordered
            else -> ordered.filter { it.id in personPhotos.ids }
        }
    }
    val found = viewed.indexOfFirst { it.id == (viewedId ?: linkedId) }
    // From then on it is no wrong link when the photo is gone.
    LaunchedEffect(isLoaded, found >= 0) {
        if (isLoaded && found >= 0 && linkedId != null) {
            viewedId = viewed[found].id
            linkedId = null
        }
    }
    if (page != null && found >= 0) SideEffect { album.lastView = LastView(viewed, page) }
    // Set when the open photo has left the album. Somebody else may have deleted it.
    val lost = album.lastView?.takeIf { isLoaded && found < 0 && viewedId != null && it.placeOf(viewedId) >= 0 }
    // Whoever is writing keeps the photo and the text. Saving it tells what happened to the photo.
    val kept = lost?.takeIf { album.isWriting }
    val shown = kept?.photos ?: viewed
    val index = when {
        kept != null -> kept.placeOf(viewedId)
        lost != null -> viewed.indexOf(photoAfter(viewedId, lost.photos, viewed))
        else -> found
    }
    // The photo that took the place of a lost one.
    var substituteId by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(lost, kept, viewedId) {
        if (lost != null && kept == null) {
            substituteId = viewed.getOrNull(index)?.id
            viewedId = substituteId
        } else if (viewedId != substituteId) {
            substituteId = null
        }
    }
    LaunchedEffect(index < 0) {
        if (index < 0) {
            album.faceTags.close()
            album.isWriting = false
        }
    }
    // Gone when Android stopped the app meanwhile. The page of the person then shows instead.
    val elsewhere = personPhotos?.elsewhere
    val foundId = viewedId?.takeIf { id -> elsewhere?.photos.orEmpty().any { it.photo.id == id } }
    val shownPerson = personId.takeIf { page?.album?.details?.faces != null }
    fun showPerson(id: String) {
        viewedId = null
        linkedId = null
        album.personPhotos = null
        album.mutations.clear()
        tab = AlbumTab.Faces
        personId = id
    }
    val openTool = tool.takeIf { page?.album?.details?.role?.canEdit == true }
    if (page == null && (load.problem as? Problem.Failed)?.status == 404) {
        MissingAlbum(header, gallery.isDemo, album.page::refresh, onBack)
    } else if (page != null && openTool != null) {
        AlbumToolPage(openTool, album, gallery, page, header, onBack = { tool = null })
    } else if (page != null && elsewhere != null && foundId != null) {
        PersonPhoto(
            album, gallery, page, elsewhere, personPhotos.name, foundId, startsSlideshow,
            onShow = { viewedId = it.id },
            onClose = {
                personPlace.showPhoto(it)
                viewedId = null
                album.personPhotos = null
            },
            onAlbum,
        )
    } else if (page != null && isLoaded && index < 0 && linkedId != null) {
        MissingPhoto(
            gallery.api, header, page.album, linkedId.orEmpty(), album.page::refresh,
            onPhoto, onBack, onAlbum = { linkedId = null },
        )
    } else if (page != null && isLoaded && index < 0 && shownPerson != null) {
        PersonScreen(
            album, gallery, page.album, photos, shownPerson, personPlace, header,
            onOpen = { photo, person, asSlideshow ->
                album.personPhotos = person
                startsSlideshow = asSlideshow
                viewedId = photo.id
            },
            onPerson = { personId = it },
            onPersonElsewhere = onPersonElsewhere,
            onBack = {
                personId = null
                album.people.refresh()
            },
        )
    } else if (page == null || index < 0) {
        AlbumPage(
            album, gallery, load, periods, photos, place, header, menu,
            tab = if (page?.album?.details?.has(tab) == false) AlbumTab.Photos else tab,
            onTab = {
                tab = it
                if (it == AlbumTab.Activity) album.activity.refresh()
                if (it == AlbumTab.Faces) album.people.refresh()
            },
            onOpen = {
                album.personPhotos = null
                startsSlideshow = false
                viewedId = it.id
            },
            onPerson = ::showPerson,
            onSearch = onSearch.takeIf { search.isAvailable },
            onMap = onMap.takeIf { hasOverview },
            onCalendar = onCalendar.takeIf { hasOverview },
            onSlideshow = {
                album.personPhotos = null
                startsSlideshow = true
                viewedId = photos.first().id
            },
            onTool = {
                tool = it
                linkedId = null
            },
            onBack,
        )
    } else {
        AlbumPhoto(
            album, gallery, page.album, shown, index,
            current = { page.photo(it.id) ?: kept?.page?.photo(it.id) ?: it },
            isPartial = (kept?.page ?: page).photos == null && page.album.details?.photoCount != 1,
            isSubstitute = viewedId != null && viewedId == substituteId,
            startsSlideshow,
            onShow = { viewedId = it.id },
            onClose = {
                if (personPhotos != null) personPlace.showPhoto(shown[index].id)
                else if (tab == AlbumTab.Photos) place.showPhoto(shown[index].id)
                viewedId = null
                linkedId = null
                album.personPhotos = null
            },
            personName = personPhotos?.name,
            onPerson = ::showPerson,
        )
    }
}

enum class AlbumTab(@StringRes val label: Int) {
    Photos(R.string.tab_photos),
    Faces(R.string.tab_faces),
    People(R.string.tab_people),
    Activity(R.string.tab_activity),
    Details(R.string.tab_details),
}

/** An older gallery service does not know all of them. */
private fun AlbumDetails.has(tab: AlbumTab) = when (tab) {
    AlbumTab.Faces -> faces != null
    AlbumTab.Activity -> activityDays > 0
    else -> true
}

/** The [photos] by month, the oldest first. */
private fun AlbumDetails.periods(photos: List<Photo>): List<Period<Photo>> = byPeriod(photos) { photoDate(it, this)?.value }

/**
 * @param periods stay the same while only details of the photos arrive.
 * @param photos the same ones with their latest details.
 */
@Composable
private fun AlbumPage(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    load: Load<AlbumPage>,
    periods: List<Period<Photo>>,
    photos: List<Photo>,
    place: PhotoPlace,
    header: Header,
    menu: MenuState,
    tab: AlbumTab,
    onTab: (AlbumTab) -> Unit,
    onOpen: (Photo) -> Unit,
    onPerson: (personId: String) -> Unit,
    onSearch: (() -> Unit)?,
    onMap: (() -> Unit)?,
    onCalendar: (() -> Unit)?,
    onSlideshow: () -> Unit,
    onTool: (AlbumTool) -> Unit,
    onBack: () -> Unit,
) {
    val page = load.data
    val album = page?.album
    val details = album?.details
    val arranged = remember(periods) { periods.flatMap { it.items } }
    val views = gallery.views
    val canEdit = details?.role?.canEdit == true
    val activity by model.activity.state.collectAsStateWithLifecycle()
    val people by model.people.state.collectAsStateWithLifecycle()
    val recognition = model.recognition
    val showsRecognition = tab == AlbumTab.Faces && details?.canRecognize == true
    if (showsRecognition) FollowRecognition(recognition, gallery, album?.id, arranged)
    val canCompare = tab == AlbumTab.Faces && canEdit && details.faces?.compare == true
    if (canCompare && (showsRecognition || !people.data.isNullOrEmpty())) FollowAcross(model.across, gallery)
    val canNameAll = details?.faces?.connect == true
    val offers by model.offers.state.collectAsStateWithLifecycle()
    val needsOffers = showsRecognition && canNameAll && canEdit && recognition.review != null
    LaunchedEffect(needsOffers) { if (needsOffers) model.offers.refresh() }
    // Otherwise each photo tells whether its faces may get names.
    val faced = if (canNameAll) arranged else photos
    val bundles by remember(showsRecognition, recognition, faced, canNameAll) {
        derivedStateOf { if (showsRecognition) recognition.known.bundles(faced, canNameAll) else FaceBundles() }
    }
    var showsOnce by rememberSaveable { mutableStateOf(false) }
    var chosen by rememberSaveable { mutableStateOf<Set<String>?>(null) }
    var isDating by rememberSaveable { mutableStateOf(false) }
    var action by rememberSaveable { mutableStateOf<BulkAction?>(null) }
    val isMember = details != null
    val known = remember(arranged) { arranged.map { it.id }.toSet() }
    val selection = remember(chosen, known, isMember) {
        Selection(chosen?.intersect(known), onChange = if (isMember) ({ chosen = it }) else null)
    }
    val selected = remember(selection, photos) { photos.filter { it.id in selection.ids.orEmpty() } }
    val isLoaded = page?.photos != null
    // A service with a short list of the photos can also store captions and tags.
    val hasTags = (details?.photoList ?: 0) > 0 || photos.any { it.description != null }
    val downloadAlbum = rememberDownload(gallery, album, photos.takeIf { isLoaded })
    val downloadSelected = rememberDownload(gallery, album, selected.takeIf { isLoaded }, onStarted = { chosen = null })
    BackHandler(enabled = selection.ids != null) { chosen = null }
    if (tab == AlbumTab.Photos) menu.Follow { place.shownMonth }

    GalleryPage(
        onRefresh = {
            if (tab == AlbumTab.Activity) model.activity.refresh()
            if (tab == AlbumTab.Faces) model.people.refresh()
            if (showsRecognition) recognition.refresh()
            if (canCompare) model.across.refresh()
            model.page.refresh()
        },
        state = place.grid,
        isLoaded = isLoaded,
        grid = if (tab == AlbumTab.Photos && isMember) Modifier.dragSelection(place, selection) else Modifier,
        bar = {
            if (selection.ids == null) {
                PageBar(header)
            } else {
                fun open(next: BulkAction, isPossible: Boolean = true) = { action = next }.takeIf { canEdit && isPossible }
                val actions = SelectionActions(
                    onDownload = { downloadSelected(selected.size == photos.size) },
                    onMove = open(BulkAction.Move, isPossible = (details?.movePhotos ?: 0) > 0),
                    onDelete = open(BulkAction.Delete),
                    onEditTags = open(BulkAction.Tag, isPossible = hasTags),
                    onChangeDate = { isDating = true }.takeIf { canEdit },
                )
                SelectionBar(selected.size, actions, onDone = { chosen = null })
            }
        },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.all_albums), onBack)
            if (page != null) {
                Introduction(
                    page,
                    onSlideshow = onSlideshow.takeIf { photos.size > 1 },
                    onSearch = onSearch.takeIf { photos.size > 1 },
                    onMap = onMap.takeIf { photos.isNotEmpty() },
                    onCalendar = onCalendar.takeIf { photos.isNotEmpty() },
                    onDownload = { downloadAlbum(true) }.takeIf { photos.isNotEmpty() },
                )
            }
            if (album != null && canEdit) PhoneUploadButton(album, gallery)
            UploadStatus(gallery)
            MutationMessage(model.mutations)
            load.problem?.let { ProblemMessage(it, onRetry = { model.page.refresh() }, header.onSignOut) }
            when {
                page != null && details == null -> EmptyBox(stringResource(R.string.album_private))
                album == null || details == null || page.photos == null -> if (load.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
                else -> {
                    Tabs(tab, details) {
                        chosen = null
                        onTab(it)
                    }
                    when (tab) {
                        AlbumTab.Photos -> PhotosTop(album, periods, views, selection, place, canEdit)
                        AlbumTab.Faces -> FacesTop(
                            people, canEdit,
                            isWaiting = showsRecognition && recognition.hasFaces(faced, bundles),
                            onRetry = { model.people.refresh() },
                            header.onSignOut,
                        ) { RecognitionTop(model, gallery, album, details, photos, header.onSignOut) }
                        AlbumTab.People -> AlbumPeople(model, gallery, album)
                        AlbumTab.Activity -> ActivityTop(model, gallery, album)
                        AlbumTab.Details -> AlbumFacts(model, gallery, page, onTool, onBack)
                    }
                }
            }
        },
    ) { width ->
        val size = views.photoSize * if (width < 600.dp) 0.6f else 1f
        val lines = remember(periods, width, size, views.squarePhotos) {
            photoLines(periods, width.value, size, views.squarePhotos, PHOTO_GAP.value)
        }
        // All tabs ask for details here, so that what one of them asked for is forgotten before the next one asks.
        if (tab == AlbumTab.Photos) {
            place.Follow(lines)
            place.LoadDetails(lines, model.photos.nearby)
        } else {
            val named = remember(tab, activity.data, recognition.review, known) {
                when (tab) {
                    AlbumTab.Activity -> activity.data?.entries.orEmpty().flatMap { it.photoIds }
                    AlbumTab.Faces -> recognition.review?.faces.orEmpty().map { it.key.photoId }
                    else -> emptyList()
                }.distinct().filter { it in known }
            }
            LoadDetails(named, model.photos.nearby)
        }
        val rows = remember(people.data, width) { personRows(people.data.orEmpty(), width) }
        val faces = remember(bundles, width) { bundleRows(bundles, width) }
        // The same one for as long as possible, because the headings go through all photos of their month with it.
        val albumOf = remember(album) { album?.let { { _: Photo -> it } } }
        val content: LazyGridScope.() -> Unit = {
            if (album != null && tab == AlbumTab.Faces) {
                personCards(rows, album.id, gallery.images, people.attempt, onPerson)
                if (canCompare) samePersonCards(model.across, album.id, gallery.images, people.attempt)
                bundleCards(
                    faces, album.id, gallery.images, people.attempt, showsOnce,
                    onShowOnce = { showsOnce = it },
                    onOpen = recognition::open,
                )
            }
            if (albumOf != null && tab == AlbumTab.Photos) {
                photos(
                    lines, albumOf, gallery.images, load.attempt, views, selection,
                    current = { page?.photo(it.id) ?: it },
                    onOpen = onOpen,
                )
            }
            val entries = activity.data
            if (album != null && tab == AlbumTab.Activity && entries != null) {
                activityEntries(entries, album, photos, gallery.images, onOpen, onOlder = model::showOlderActivity)
            }
        }
        content
    }
    if (isDating && album != null) {
        DateDialog(
            model, gallery, album,
            selected,
            onClose = { isDating = false },
            onSaved = { chosen = null },
        )
    }
    val faceRules = details?.faces
    if (showsRecognition && faceRules != null) {
        ReviewDialog(
            recognition, album.id, photos, people.data.orEmpty().map { it.name }, faceRules.nameLength, gallery.images, people.attempt,
            offers = offers.data.orEmpty(),
        )
        AnswerMessage(recognition)
    }
    if (canCompare) SamePersonMessage(model.across)
    UploadReviews(gallery, album?.id)
    if (album != null) {
        BulkDialogs(
            model, gallery, album, photos, selected, action,
            onAction = { action = it },
            onFinished = { left -> chosen = left.ifEmpty { null } },
        )
    }
}

/** Keeps what the Faces tab shows of recognition up to date. */
@Composable
private fun FollowRecognition(recognition: RecognitionController, gallery: GalleryViewModel, albumId: String?, photos: List<Photo>) {
    LifecycleStartEffect(recognition) {
        recognition.refresh()
        onStopOrDispose { }
    }
    val state by gallery.scans.state.collectAsStateWithLifecycle()
    val step = state?.takeIf { it.source === gallery.api && it.album.id == albumId }?.step
    val isScanning = step is ScanStep.Preparing || step is ScanStep.Scanning || step is ScanStep.Interrupted
    val isOver = step is ScanStep.End
    LaunchedEffect(recognition, isScanning, isOver) {
        if (isScanning) recognition.expectScan()
        if (isOver) recognition.refresh()
    }
    LaunchedEffect(recognition.known.groupKey, photos) { recognition.known.group(photos) }
}

@Composable
private fun Introduction(
    page: AlbumPage,
    onSlideshow: (() -> Unit)?,
    onSearch: (() -> Unit)?,
    onMap: (() -> Unit)?,
    onCalendar: (() -> Unit)?,
    onDownload: (() -> Unit)?,
) {
    PageTitle(page.album.title, Modifier.padding(top = 8.dp, bottom = 8.dp))
    val details = page.album.details ?: return
    val facts = joinFacts(
        page.dateLabel(),
        details.location,
        photoCount(details.photoCount),
        details.role.label(),
    )
    MutedText(facts, Modifier.padding(bottom = 16.dp))
    if (details.description.isNotBlank()) Text(details.description, Modifier.padding(bottom = 16.dp))
    LinkButtons(GalleryLink(page.album.id, alias = page.album.alias)) {
        if (onSlideshow != null) LinkButton(stringResource(R.string.slideshow), onSlideshow)
        if (onSearch != null) LinkButton(stringResource(R.string.search_album), onSearch)
        if (onMap != null) LinkButton(stringResource(R.string.map), onMap)
        if (onCalendar != null) LinkButton(stringResource(R.string.calendar), onCalendar)
        if (onDownload != null) LinkButton(stringResource(R.string.download_album), onDownload)
    }
}

/** The date of the album, or the best guess from its cover and files. Empty when there is nothing to guess from. */
@Composable
fun AlbumPage.dateLabel(): String {
    val details = album.details ?: return ""
    val cover = details.coverPhotoId?.let(::photo) ?: details.cover
    return LocalResources.current.albumDateLabel(albumDate(details.copy(cover = cover)))
}

@Composable
private fun Tabs(tab: AlbumTab, details: AlbumDetails, onTab: (AlbumTab) -> Unit) {
    val shown = AlbumTab.entries.filter { details.has(it) }
    val style = MaterialTheme.typography.titleSmall
    val measurer = rememberTextMeasurer()
    val labels = shown.map { measurer.measure(stringResource(it.label), style, maxLines = 1).size.width }
    val space = with(LocalDensity.current) { (TabPadding * 2).roundToPx() }
    val mark = with(LocalDensity.current) { MarkSpace.roundToPx() }
    val tabs = @Composable {
        shown.forEach {
            Tab(it == tab, { onTab(it) }, unselectedContentColor = palette.muted) {
                Row(
                    Modifier.heightIn(min = 48.dp).padding(horizontal = TabPadding),
                    Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
                ) {
                    Text(stringResource(it.label), style = style, maxLines = 1)
                    if (it == AlbumTab.Activity && details.newActivity) ActivityMark()
                }
            }
        }
    }
    val line = @Composable { HorizontalDivider(color = palette.border) }
    BoxWithConstraints(Modifier.padding(top = 12.dp)) {
        // On a narrow phone or with large text the labels need more than an equal share each.
        if ((labels.max() + space + mark) * shown.size <= constraints.maxWidth) {
            SecondaryTabRow(shown.indexOf(tab), containerColor = Color.Transparent, contentColor = palette.text, divider = line, tabs = tabs)
        } else {
            SecondaryScrollableTabRow(
                shown.indexOf(tab), containerColor = Color.Transparent, contentColor = palette.text,
                edgePadding = 0.dp, divider = line, minTabWidth = 0.dp, tabs = tabs,
            )
        }
    }
}

private val TabPadding = 10.dp
private val MarkSpace = 14.dp

/** What stands above the photos. */
@Composable
private fun PhotosTop(
    album: Album,
    periods: List<Period<Photo>>,
    views: ViewSettings,
    selection: Selection,
    place: PhotoPlace,
    canEdit: Boolean,
) {
    var isPromptClosed by rememberSaveable { mutableStateOf(false) }
    if (periods.isEmpty()) {
        if (!canEdit) EmptyBox(stringResource(R.string.album_empty))
        else EmptyState(stringResource(R.string.album_empty_advice), stringResource(R.string.album_empty))
        return
    }
    PhotoToolbar(periods, views, selection, onJump = place::showMonth)
    if (!canEdit || selection.onChange == null || selection.ids != null || isPromptClosed) return
    val uncertain = remember(album, periods) {
        val details = album.details
        periods.flatMap { it.items }.filter { details != null && photoDate(it, details).isUncertain }.map { it.id }.toSet()
    }
    if (uncertain.isNotEmpty()) {
        DatePrompt(uncertain.size, onSetDate = { selection.onChange(uncertain) }, onDismiss = { isPromptClosed = true })
    }
}
