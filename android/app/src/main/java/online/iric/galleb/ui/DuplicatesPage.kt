package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.copyToKeep
import online.iric.galleb.gallery.duplicateGroups
import online.iric.galleb.gallery.extraCopies
import online.iric.galleb.gallery.localDay

/** Groups the identical photos of an album, and offers to delete all but one of each. */
@Composable
fun DuplicatesPage(model: AlbumViewModel, gallery: GalleryViewModel, page: AlbumPage, header: Header, onBack: () -> Unit) {
    val album = page.album
    val details = album.details ?: return
    val load by model.page.state.collectAsStateWithLifecycle()
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    val resources = LocalResources.current
    val detailsProblem = loadAllDetails(model, page.photos)
    // Only the details of all photos tell which of them are the same.
    val compared = remember(page.photos) { page.photos?.takeIf { photos -> photos.all { it.hasDetails } } }
    val groups = remember(compared) { duplicateGroups(compared.orEmpty()) }
    val unknown = remember(compared) { compared.orEmpty().count { it.digest.isEmpty() } }
    val problem = load.problem ?: detailsProblem
    val scope = rememberCoroutineScope()
    fun refresh(): Job = scope.launch {
        model.page.refresh().join()
        model.everything.refresh()
    }
    var kept by rememberSaveable { mutableStateOf<Set<String>>(emptySet()) }
    var deletingIds by rememberSaveable { mutableStateOf<Set<String>?>(null) }
    fun extrasOf(group: List<Photo>) = extraCopies(group, kept, details.coverPhotoId)
    fun ask(extras: List<Photo>) {
        model.mutations.clear()
        deletingIds = extras.map { it.id }.toSet()
    }
    val extras = groups.map(::extrasOf).filter { it.isNotEmpty() }

    GalleryPage(
        onRefresh = ::refresh,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.album_details_link), onBack)
            PageTitle(stringResource(R.string.duplicates_title), Modifier.padding(top = 8.dp, bottom = 8.dp))
            MutedText(album.title)
            if (compared == null) {
                if (problem == null) EmptyBox(stringResource(R.string.duplicates_checking))
            } else {
                val explanation = if (groups.isEmpty()) R.string.duplicates_none else R.string.duplicates_explained
                MutedText(stringResource(explanation), Modifier.padding(vertical = 12.dp))
                if (unknown > 0) {
                    MutedText(
                        pluralStringResource(R.plurals.duplicates_unknown, unknown, unknown),
                        Modifier.padding(bottom = 12.dp),
                    )
                }
            }
            if (extras.size > 1) {
                val total = extras.sumOf { it.size }
                ActionButton(stringResource(R.string.duplicates_delete_all, total), { ask(extras.flatten()) }, enabled = !mutation.busy)
            }
            MutationMessage(model.mutations)
            if (problem != null) ProblemMessage(problem, onRetry = { refresh() }, header.onSignOut)
        },
    ) {
        {
            items(groups, key = { it.first().digest }) { group ->
                DuplicateGroup(
                    album, group,
                    keep = copyToKeep(group, kept, details.coverPhotoId),
                    extras = extrasOf(group).size,
                    gallery.images,
                    enabled = !mutation.busy,
                    onKeep = { photo -> kept = kept - group.map { it.id }.toSet() + photo.id },
                    onDelete = { ask(extrasOf(group)) },
                )
            }
        }
    }
    // Checked again, because the album may have changed since the user was asked.
    val deleting = extras.flatten().filter { it.id in deletingIds.orEmpty() }
    if (deleting.isNotEmpty()) {
        ConfirmDeletion(
            pluralStringResource(R.plurals.duplicates_delete_question, deleting.size),
            model.mutations,
            onClose = { deletingIds = null },
            gallery.isDemo,
            text = pluralStringResource(
                R.plurals.duplicates_delete_text, deleting.size, deleting.size, album.title, details.binDays,
            ),
            isPermanent = false,
        ) {
            model.mutations.run(
                onSuccess = {
                    deletingIds = null
                    gallery.albums.reload()
                },
                message = resources.getQuantityString(R.plurals.duplicates_deleted, deleting.size, deleting.size),
            ) {
                try {
                    deleting.map { gallery.api.deletePhoto(album.id, it.id).cleanupPending }.any { it }
                } catch (e: GalleryException) {
                    // Some copies may be gone already.
                    model.page.reload().join()
                    gallery.albums.reload()
                    throw e
                }
            }
        }
    }
}

@Composable
private fun DuplicateGroup(
    album: Album,
    group: List<Photo>,
    keep: Photo,
    extras: Int,
    images: ImageLoader,
    enabled: Boolean,
    onKeep: (Photo) -> Unit,
    onDelete: () -> Unit,
) {
    val resources = LocalResources.current
    Column(Modifier.padding(top = 24.dp)) {
        Heading(stringResource(R.string.duplicates_identical, group.size), 18.sp)
        Column(Modifier.padding(vertical = 8.dp).selectableGroup()) {
            group.forEach { photo ->
                Row(
                    Modifier.fillMaxWidth()
                        .selectable(photo == keep, enabled, Role.RadioButton) { onKeep(photo) }
                        .padding(vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(photo == keep, onClick = null, enabled = enabled)
                    Thumbnail(
                        photo.image(album.id, PhotoVariant.Thumbnail),
                        images,
                        Modifier.size(64.dp).clip(RoundedCornerShape(6.dp)),
                    )
                    Column(Modifier.weight(1f)) {
                        Text(photo.name, fontWeight = FontWeight.SemiBold)
                        MutedText(
                            joinFacts(
                                localDay(photo.uploadedAt)?.let { resources.getString(R.string.duplicates_added, resources.formatDate(it)) },
                                if (photo.id == album.details?.coverPhotoId) stringResource(R.string.album_cover) else null,
                            ),
                        )
                    }
                }
            }
        }
        if (extras < group.size - 1) {
            MutedText(stringResource(R.string.duplicates_own_only), Modifier.padding(bottom = 8.dp))
        }
        if (extras > 0) ActionButton(pluralStringResource(R.plurals.duplicates_delete, extras, extras), onDelete, enabled = enabled)
    }
}

/**
 * Loads the details of all [photos] of the album while this is shown, for what can't be told without them.
 *
 * @return why that failed. `model.everything.refresh()` tries again.
 */
@Composable
fun loadAllDetails(model: AlbumViewModel, photos: List<Photo>?): Problem? {
    val everything by model.everything.state.collectAsStateWithLifecycle()
    val isIncomplete = photos?.any { it.details != DetailsState.Complete } == true
    LaunchedEffect(model) { model.everything.refresh() }
    // The album may have been loaded again meanwhile. This does nothing while requests are running.
    LaunchedEffect(photos, everything.data) {
        if (isIncomplete && everything.problem == null) model.everything.refresh()
    }
    return everything.problem.takeIf { isIncomplete }
}
