package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.ActivityEntry
import online.iric.galleb.gallery.ActivityPage
import online.iric.galleb.gallery.ActivityType
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.ui.theme.palette

/** What stands above the activity. Looking at it takes the mark away from the album. */
@Composable
fun ActivityTop(model: AlbumViewModel, gallery: GalleryViewModel, album: Album) {
    val details = album.details ?: return
    val activity by model.activity.state.collectAsStateWithLifecycle()
    val latest = activity.data?.latest.orEmpty()
    LaunchedEffect(details.newActivity, latest) {
        if (details.newActivity && latest.isNotEmpty()) model.markActivitySeen(latest)?.let(gallery::onActivitySeen)
    }
    SectionHeading(stringResource(R.string.tab_activity))
    MutedText(
        pluralStringResource(R.plurals.activity_notice, details.activityDays, details.activityDays),
        Modifier.padding(bottom = 8.dp),
    )
    activity.problem?.let {
        MessageBox(it.text(), palette.error, Modifier.announced())
        ActionButton(stringResource(R.string.retry), { model.activity.refresh() }, Modifier.padding(vertical = 8.dp))
    }
    if (activity.data == null && activity.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
}

fun LazyGridScope.activityEntries(
    page: ActivityPage, album: Album, photos: List<Photo>, images: ImageLoader, onOpen: (Photo) -> Unit, onOlder: () -> Job,
) {
    if (page.entries.isEmpty() && page.cursor == null) {
        item(key = "activity:none") { EmptyBox(stringResource(R.string.activity_none)) }
    }
    val byId = photos.associateBy { it.id }
    items(page.entries, key = { "activity:${it.id}" }) { entry ->
        ActivityRow(album, entry, entry.photoIds.mapNotNull(byId::get), images, onOpen)
    }
    if (page.cursor != null) item(key = "activity:older") { OlderButton(onOlder) }
}

@Composable
private fun ActivityRow(album: Album, entry: ActivityEntry, photos: List<Photo>, images: ImageLoader, onOpen: (Photo) -> Unit) {
    Column {
        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), Arrangement.spacedBy(12.dp)) {
            Picture(entry.actor, images, 36.dp)
            Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                Column(Modifier.semantics(mergeDescendants = true) { }) {
                    Text(entry.text())
                    MutedText(LocalResources.current.formatMoment(entry.at).orEmpty())
                }
                if (photos.isNotEmpty()) {
                    FlowRow(
                        Modifier.padding(top = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        photos.forEach { photo -> SmallPhoto(album, photo, images) { onOpen(photo) } }
                    }
                }
            }
        }
        HorizontalDivider(color = palette.border)
    }
}

@Composable
private fun SmallPhoto(album: Album, photo: Photo, images: ImageLoader, onOpen: () -> Unit) {
    val open = stringResource(R.string.activity_open_photo, photo.name)
    Thumbnail(
        PhotoImage(album.id, photo.id, PhotoVariant.Thumbnail),
        images,
        Modifier
            .size(56.dp)
            .clip(RoundedCornerShape(6.dp))
            .clickable(role = Role.Button, onClick = onOpen)
            .semantics { contentDescription = open },
    )
}

@Composable
private fun OlderButton(onOlder: () -> Job) {
    val scope = rememberCoroutineScope()
    var isLoading by remember { mutableStateOf(false) }
    ActionButton(
        stringResource(R.string.activity_older),
        {
            isLoading = true
            scope.launch {
                onOlder().join()
                isLoading = false
            }
        },
        Modifier.padding(top = 16.dp),
        enabled = !isLoading,
    )
}

@Composable
private fun ActivityEntry.text(): String {
    val who = actor.label().ifEmpty { stringResource(R.string.activity_someone) }
    val whom = when {
        person?.isSelf == true -> stringResource(R.string.activity_to_you)
        person?.name.isNullOrEmpty() -> stringResource(R.string.activity_to_someone)
        else -> person.name
    }
    val photos = photoCount(count)
    val newRole = role?.label().orEmpty()
    return when (type) {
        ActivityType.PhotosAdded -> stringResource(R.string.activity_photos_added, who, photos)
        ActivityType.PhotosBinned -> stringResource(R.string.activity_photos_binned, who, photos)
        ActivityType.PhotosRestored -> stringResource(R.string.activity_photos_restored, who, photos)
        ActivityType.PhotosMovedOut ->
            if (otherAlbum == null) stringResource(R.string.activity_photos_moved_out_unknown, who, photos)
            else stringResource(R.string.activity_photos_moved_out, who, photos, otherAlbum.title)
        ActivityType.PhotosMovedIn ->
            if (otherAlbum == null) stringResource(R.string.activity_photos_moved_in_unknown, who, photos)
            else stringResource(R.string.activity_photos_moved_in, who, photos, otherAlbum.title)
        ActivityType.MemberAdded -> stringResource(R.string.activity_member_added, who, whom, newRole)
        ActivityType.MemberJoined -> stringResource(R.string.activity_member_joined, who)
        ActivityType.MemberRemoved ->
            stringResource(if (wasInvited) R.string.activity_invitation_cancelled else R.string.activity_member_removed, who, whom)
        ActivityType.MemberRole -> {
            val previous = previousRole?.label().orEmpty()
            if (person?.isSelf == true) stringResource(R.string.activity_your_role, who, previous, newRole)
            else stringResource(R.string.activity_member_role, who, whom, previous, newRole)
        }
        ActivityType.AlbumRenamed -> stringResource(R.string.activity_album_renamed, who, previousTitle, title)
        ActivityType.AlbumDate ->
            if (date.isEmpty()) stringResource(R.string.activity_date_removed, who)
            else stringResource(R.string.activity_date_changed, who, LocalResources.current.formatDate(date))
    }
}

/** Marks an album where others did something since the user last looked. */
@Composable
fun ActivityMark(modifier: Modifier = Modifier) {
    val description = stringResource(R.string.activity_new)
    Box(modifier.size(8.dp).background(palette.accent, CircleShape).semantics { contentDescription = description })
}
