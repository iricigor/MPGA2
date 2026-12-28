package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.BinnedPhoto
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.daysLeft
import online.iric.galleb.gallery.localDay
import online.iric.galleb.ui.theme.palette

/** The deleted photos of an album that the user may restore. */
@Composable
fun RecycleBinPage(model: AlbumViewModel, gallery: GalleryViewModel, album: Album, header: Header, onBack: () -> Unit) {
    val details = album.details ?: return
    val load by model.bin.state.collectAsStateWithLifecycle()
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    val resources = LocalResources.current
    val photos = load.data.orEmpty()
    val isAdmin = details.role == Role.Admin
    var deletingId by rememberSaveable { mutableStateOf<String?>(null) }
    var isEmptying by rememberSaveable { mutableStateOf(false) }

    /** Somebody else may have restored or deleted a photo first, so a failure loads the bin again. */
    suspend fun <T> changing(change: suspend () -> T): T = try {
        change()
    } catch (e: GalleryException) {
        model.bin.reload()
        throw e
    }

    LifecycleStartEffect(model) {
        model.bin.refresh()
        onStopOrDispose { }
    }
    GalleryPage(
        onRefresh = { model.bin.refresh() },
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.album_details_link), onBack)
            PageTitle(stringResource(R.string.bin_title), Modifier.padding(top = 8.dp, bottom = 8.dp))
            MutedText(joinFacts(album.title, if (isAdmin) null else stringResource(R.string.bin_own_photos)))
            MutedText(stringResource(R.string.bin_explained, details.binDays), Modifier.padding(vertical = 12.dp))
            if (isAdmin && photos.isNotEmpty()) {
                ActionButton(stringResource(R.string.bin_empty_action), { model.mutations.clear(); isEmptying = true }, enabled = !mutation.busy)
            }
            MutationMessage(model.mutations)
            load.problem?.let { ProblemMessage(it, onRetry = { model.bin.refresh() }, header.onSignOut) }
            when {
                load.data == null -> if (load.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
                photos.isEmpty() -> EmptyBox(stringResource(R.string.bin_empty))
            }
        },
    ) {
        {
            items(photos, key = { it.photo.id }) { item ->
                BinnedRow(
                    album, item, gallery.images, enabled = !mutation.busy,
                    onRestore = {
                        model.mutations.run(
                            onSuccess = { gallery.albums.reload() },
                            message = resources.getString(R.string.photo_restored, item.photo.name, album.title),
                        ) {
                            changing { gallery.api.restorePhoto(album.id, item.photo.id) }
                            false
                        }
                    },
                    onDelete = {
                        model.mutations.clear()
                        deletingId = item.photo.id
                    },
                )
            }
        }
    }
    photos.find { it.photo.id == deletingId }?.photo?.let { photo ->
        ConfirmDeletion(
            stringResource(R.string.bin_delete_question),
            model.mutations,
            onClose = { deletingId = null },
            gallery.isDemo,
            text = stringResource(R.string.bin_delete_text, photo.name),
        ) {
            model.mutations.run(
                onSuccess = { deletingId = null },
                message = resources.getString(R.string.bin_photo_deleted, photo.name),
            ) {
                changing { gallery.api.deletePermanently(album.id, photo.id).cleanupPending }
            }
        }
    }
    if (isEmptying && photos.isNotEmpty()) {
        ConfirmDeletion(
            stringResource(R.string.bin_empty_question),
            model.mutations,
            onClose = { isEmptying = false },
            gallery.isDemo,
            text = pluralStringResource(R.plurals.bin_empty_text, photos.size, photos.size, album.title),
        ) {
            model.mutations.run(
                onSuccess = { isEmptying = false },
                message = resources.getQuantityString(R.plurals.bin_emptied, photos.size, photos.size),
            ) {
                changing { gallery.api.emptyBin(album.id, photos.first().deletedAt).cleanupPending }
            }
        }
    }
}

@Composable
private fun BinnedRow(
    album: Album, item: BinnedPhoto, images: ImageLoader, enabled: Boolean, onRestore: () -> Unit, onDelete: () -> Unit,
) {
    val resources = LocalResources.current
    val photo = item.photo
    val deletedOn = localDay(item.deletedAt)?.let(resources::formatDate).orEmpty()
    val removedOn = localDay(item.expiresAt)?.let(resources::formatDate).orEmpty()
    val daysLeft = item.daysLeft()
    val restore = stringResource(R.string.bin_restore_named, photo.name)
    val delete = stringResource(R.string.bin_delete_named, photo.name)
    Column(Modifier.padding(vertical = 12.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Thumbnail(
                PhotoImage(album.id, photo.id, PhotoVariant.Thumbnail, isBinned = true),
                images,
                Modifier.size(64.dp).clip(RoundedCornerShape(6.dp)),
            )
            Column(Modifier.weight(1f)) {
                Text(photo.name, fontWeight = FontWeight.SemiBold)
                MutedText(
                    if (item.deletedBy.isEmpty()) stringResource(R.string.bin_deleted_on, deletedOn)
                    else stringResource(R.string.bin_deleted_by, item.deletedBy, deletedOn),
                )
                MutedText(pluralStringResource(R.plurals.bin_removed_on, daysLeft, removedOn, daysLeft))
            }
        }
        FlowRow(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ActionButton(
                stringResource(R.string.bin_restore), onRestore,
                Modifier.semantics { contentDescription = restore }, enabled = enabled,
            )
            QuietButton(
                stringResource(R.string.bin_delete), onDelete,
                Modifier.semantics { contentDescription = delete }, enabled,
            )
        }
    }
    HorizontalDivider(color = palette.border)
}
