package online.iric.galleb.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.node.Ref
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.ui.theme.DarkSurroundings
import online.iric.galleb.ui.theme.palette

/**
 * One photo of an album, with what the user may change about it.
 *
 * @param current finds what is known about a photo by now, because the [photos] can be older.
 * @param isPartial whether the other photos are still being loaded, as after a link to this one.
 * @param isSubstitute whether this photo is only shown because the one before it has left the album.
 * @param personName whose photos these are, or null for all photos of the album.
 * @param onPerson shows all photos of a person.
 */
@Composable
fun AlbumPhoto(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    index: Int,
    current: (Photo) -> Photo,
    isPartial: Boolean,
    isSubstitute: Boolean,
    startsSlideshow: Boolean,
    onShow: (Photo) -> Unit,
    onClose: () -> Unit,
    personName: String?,
    onPerson: (personId: String) -> Unit,
) {
    val photo = current(photos[index])
    val canEdit = album.details?.role?.canEdit == true
    var isDescribing by rememberSaveable(photo.id) { mutableStateOf(false) }
    var isDating by rememberSaveable(photo.id) { mutableStateOf(false) }
    var isDeleting by rememberSaveable(photo.id) { mutableStateOf(false) }
    var isEditing by rememberSaveable(photo.id) { mutableStateOf(false) }
    var isReverting by rememberSaveable(photo.id) { mutableStateOf(false) }
    val canRework = album.details?.editPhotos == true && photo.description?.canEdit == true
    // It is not known yet what the user may do with this photo. The buttons are there, but can't be used.
    val isUnsure = canEdit && !photo.hasDetails
    val isCommenting by remember(model, photo.id) {
        val comments = model.responses(photo.id).comments
        derivedStateOf { comments.isWriting }
    }
    val isWriting = isDescribing || isDating || isDeleting || isEditing || isReverting || isCommenting || model.faceTags.isTagging
    SideEffect { model.isWriting = isWriting }
    // The details go missing for a moment if somebody else edits the photo. An open dialog goes on with the last ones.
    val lastKnown = remember(photo.id) { Ref<Photo>() }
    SideEffect { if (photo.hasDetails) lastKnown.value = photo }
    val known = if (photo.hasDetails) photo else lastKnown.value ?: photo
    // Keeps the open panel while the editor takes the place of the viewer.
    val viewer = rememberSaveableStateHolder()
    val mutations = model.mutations
    val state by mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(mutations) { mutations.clear() }
    // Not told by the editor itself, because Android creates that again when the screen turns while it is saving.
    LaunchedEffect(model.editedPhotoId, photo.id) {
        if (model.editedPhotoId == null) return@LaunchedEffect
        model.editedPhotoId = null
        isEditing = false
        isReverting = false
        mutations.clear()
    }
    val favorites by gallery.favorites.state.collectAsStateWithLifecycle()
    LaunchedEffect(gallery) { gallery.favorites.forgetProblem() }

    DarkSurroundings {
        if (isEditing) {
            PhotoEditor(
                model, gallery, album, known,
                onClose = {
                    isEditing = false
                    mutations.clear()
                },
            )
            return@DarkSurroundings
        }
        val faces = album.details?.faces?.let {
            ViewerFaces(
                model.faceTags, it.nameLength, onPerson,
                recognition = model.recognition.takeIf { album.details.canRecognize },
                picture = { face, modifier -> FaceImage(album.id, face, gallery.images, attempt = 0, modifier) },
                canTagAll = canEdit.takeIf { _ -> it.connect },
            )
        }
        // Other albums only matter for faces that look like nobody of this one.
        val needsOthers = album.details?.faces?.compare == true && faces?.open().orEmpty().any { it.person == null || it.from != null }
        if (needsOthers) FollowAcross(model.across, gallery)
        viewer.SaveableStateProvider("viewer") {
            PhotoViewer(
                { album }, photos, index,
                images = gallery.images,
                views = gallery.views,
                details = model::details,
                onShow, onClose,
                onDescribe = if (photo.description?.canEdit == true) ({ isDescribing = true }) else null,
                onEditDate = if (canEdit) ({ isDating = true }) else null,
                favorite = favorites.isFavorite(photo)?.let { isFavorite ->
                    FavoriteMark(isFavorite) { chosen ->
                        gallery.favorites.mark(album.id, photo, chosen, onDone = { model.showFavorite(photo.id, chosen) })
                    }
                } ?: FavoriteMark(isOn = false, onChange = null).takeIf { favorites.isAvailable && !photo.hasDetails },
                privacy = if (gallery.isDemo) null else stringResource(R.string.photo_privacy),
                startsSlideshow = startsSlideshow,
                collectionName = personName,
                faces = faces,
                message = {
                    FavoriteProblem(favorites.problem)
                    val margin = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp).announced()
                    if (isSubstitute) MessageBox(stringResource(R.string.photo_gone), palette.warning, margin)
                    val problem = state.problem
                    when {
                        isDescribing || isDating || isDeleting || isReverting -> Unit
                        problem != null -> MessageBox(problem.text(), palette.error, margin)
                        state.completed && state.cleanupPending -> MessageBox(stringResource(R.string.cleanup_pending), palette.warning, margin)
                    }
                },
                responses = album.details?.responses?.let { rules ->
                    { shown -> ResponseSection(model.responses(shown.id), rules, gallery.images) }
                },
                edited = { shown -> EditSection(gallery, album, shown, onRevert = if (canRework) ({ isReverting = true }) else null) },
                current = current,
                isPartial = isPartial,
                nearby = model.photos.nearby,
            ) { close ->
                LinkMenuActions(GalleryLink(album.id, photo.id), close)
                if (canRework || isUnsure && album.details.editPhotos) {
                    MenuAction(stringResource(R.string.edit_photo), enabled = canRework && !state.busy) {
                        close()
                        isEditing = true
                    }
                }
                if (canEdit && photo.id != album.details.coverPhotoId) {
                    MenuAction(stringResource(R.string.set_cover), enabled = !state.busy) {
                        close()
                        mutations.run(onSuccess = { gallery.albums.reload() }) {
                            gallery.api.setCover(album.id, photo.id)
                            false
                        }
                    }
                }
                if (photo.canDelete || isUnsure) {
                    MenuAction(stringResource(R.string.delete_photo), enabled = photo.canDelete && !state.busy) {
                        close()
                        mutations.clear()
                        isDeleting = true
                    }
                }
            }
        }
        if (isDescribing) {
            DescriptionDialog(
                model, known, remember(photos, current) { photos.map(current) },
                onClose = {
                    isDescribing = false
                    mutations.clear()
                },
            )
        }
        if (isDating) {
            DateDialog(
                model, gallery, album, listOf(photo),
                onClose = {
                    isDating = false
                    mutations.clear()
                },
            )
        }
        if (isReverting) {
            RevertDialog(
                model, gallery, photo,
                onClose = {
                    isReverting = false
                    mutations.clear()
                },
            )
        }
        if (isDeleting) {
            val binDays = album.details?.binDays ?: 0
            val moved = if (binDays > 0) stringResource(R.string.bin_moved, known.name) else null
            ConfirmDeletion(
                stringResource(R.string.delete_photo_named, known.name), mutations,
                onClose = {
                    isDeleting = false
                    mutations.clear()
                },
                gallery.isDemo,
                text = if (binDays > 0) stringResource(R.string.bin_move_text, album.title, binDays) else null,
                isPermanent = binDays == 0,
            ) {
                mutations.run(onSuccess = { onClose(); gallery.albums.reload() }, message = moved) {
                    gallery.api.deletePhoto(album.id, photo.id).cleanupPending
                }
            }
        }
    }
}