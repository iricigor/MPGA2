package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.material3.TextButton
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.ui.theme.palette

@Composable
fun AlbumsScreen(gallery: GalleryViewModel, header: Header, onOpen: (Album) -> Unit) {
    val albums by gallery.albums.state.collectAsStateWithLifecycle()
    var creating by rememberSaveable { mutableStateOf(false) }
    LifecycleStartEffect(gallery) {
        gallery.albums.refresh()
        onStopOrDispose { }
    }
    GalleryPage(
        onRefresh = gallery.albums::refresh,
        columns = GridCells.Adaptive(150.dp),
        columnGap = 20.dp,
        isLoaded = albums.data != null,
        top = {
            PageHeader(header)
            PageTitle(stringResource(R.string.albums_title))
            if (albums.data != null && gallery.api.canCreateAlbums) {
                TextButton(onClick = { creating = true }) { Text(stringResource(R.string.create_album)) }
            }
            MutationMessage(gallery.mutations)
            UploadHistory(gallery)
            albums.problem?.let { ProblemMessage(it, onRetry = { gallery.albums.refresh() }, header.onSignOut) }
            when {
                albums.data == null && albums.problem == null -> EmptyBox(stringResource(R.string.loading_gallery))
                albums.data?.isEmpty() == true -> EmptyBox(stringResource(R.string.albums_empty))
            }
        },
    ) {
        items(albums.data.orEmpty(), key = { it.id }) { album ->
            AlbumCard(album, gallery.images, albums.attempt, onOpen = { onOpen(album) }, Modifier.padding(bottom = 20.dp))
        }
    }
    if (creating) AlbumEditor(null, gallery.mutations, onClose = { creating = false }) { input, close ->
        var created: Album? = null
        gallery.mutations.run(onSuccess = { close(); created?.let(onOpen) }) {
            created = gallery.api.createAlbum(input)
            false
        }
    }
}

@Composable
private fun AlbumCard(album: Album, images: ImageLoader, attempt: Int, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(14.dp)
    val details = album.details
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(palette.surface)
            .border(1.dp, palette.border, shape)
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(start = 10.dp, top = 10.dp, end = 10.dp, bottom = 14.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Cover(album, images, attempt)
        Text(album.title, fontWeight = FontWeight.Bold)
        if (details == null) {
            MutedText(stringResource(R.string.album_not_member))
        } else {
            val facts = joinFacts(details.date?.let { longDate(it) }, details.location)
            if (facts.isNotEmpty()) MutedText(facts)
            MutedText(photoCount(details.photoCount))
        }
    }
}

@Composable
private fun Cover(album: Album, images: ImageLoader, attempt: Int) {
    val details = album.details
    val photoId = details?.coverPhotoId
    Box(
        Modifier
            .padding(bottom = 8.dp)
            .fillMaxWidth()
            .aspectRatio(4f / 3f)
            .clip(RoundedCornerShape(8.dp))
            .background(palette.subtle),
        contentAlignment = Alignment.Center,
    ) {
        when {
            details == null -> MutedText(stringResource(R.string.cover_private))
            photoId != null ->
                CroppedPhoto(PhotoImage(album.id, photoId, PhotoVariant.Thumbnail), description = null, images, attempt)
            details.photoCount > 0 -> MutedText(stringResource(R.string.cover_unavailable))
            else -> MutedText(stringResource(R.string.cover_empty))
        }
    }
}
