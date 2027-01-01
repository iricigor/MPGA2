package online.iric.galleb.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Photo
import online.iric.galleb.ui.theme.palette

/**
 * A photo of somebody who is in several albums. If it is gone meanwhile, the next one follows.
 *
 * @param home the album that is open.
 * @param onClose gets the photo that was shown last.
 */
@Composable
fun PersonPhoto(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    home: AlbumPage,
    elsewhere: PhotosElsewhere,
    name: String,
    photoId: String,
    startsSlideshow: Boolean,
    onShow: (Photo) -> Unit,
    onClose: (photoId: String) -> Unit,
    onAlbum: (albumId: String, photoId: String) -> Unit,
) {
    val load by elsewhere.person.page.state.collectAsStateWithLifecycle()
    val person = load.data
    val left = remember(elsewhere, home, person) { elsewhere.left(home, person?.others.orEmpty()) }
    val shown = left.find { it.id == photoId } ?: photoAfter(photoId, elsewhere.photos.map { it.photo }, left)
    var substituteId by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(photoId, shown?.id) {
        when {
            shown == null -> onClose(photoId)
            shown.id != photoId -> {
                substituteId = shown.id
                onShow(shown)
            }
            photoId != substituteId -> substituteId = null
        }
    }
    if (shown == null) return
    PhotoAcrossAlbums(
        gallery, elsewhere.photos, left, left.indexOf(shown), elsewhere.places, startsSlideshow, onShow,
        onClose = { onClose(shown.id) },
        onAlbum,
        onMarked = { photo, isFavorite -> model.showFavorite(photo.id, isFavorite) },
        collectionName = name,
        current = { home.photo(it.id) ?: person?.photo(it.id) ?: it },
        nearby = model.photos.nearby,
        isSubstitute = shown.id == substituteId,
    )
}

/** Tells in the photo viewer why it went on to another photo. */
@Composable
fun GoneNotice() {
    MessageBox(
        stringResource(R.string.photo_gone),
        palette.warning,
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp).announced(),
    )
}
