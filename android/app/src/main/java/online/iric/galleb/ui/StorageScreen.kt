package online.iric.galleb.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.text.NumberFormat
import online.iric.galleb.R
import online.iric.galleb.gallery.MediaUsage
import online.iric.galleb.gallery.Problem

@Composable
fun StorageScreen(gallery: GalleryViewModel, header: Header, onBack: () -> Unit) {
    val state by gallery.storage.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(gallery) {
        gallery.storage.refresh()
        onStopOrDispose { }
    }
    GalleryPage(
        onRefresh = { if (state.allowed) gallery.storage.refresh() else gallery.albums.refresh() },
        top = {
            PageHeader(header)
            LinkButton(stringResource(R.string.return_to_gallery), onBack)
            PageTitle(stringResource(R.string.storage_title))
            when {
                state.problem != null -> {
                    if ((state.problem as? Problem.Failed)?.status == 404) {
                        EmptyBox(stringResource(R.string.storage_measurement_unavailable))
                    }
                    ProblemMessage(
                        requireNotNull(state.problem),
                        onRetry = { if (state.allowed) gallery.storage.refresh() else gallery.albums.refresh() },
                        header.onSignOut,
                    )
                }
                !state.allowed -> EmptyBox(stringResource(R.string.storage_unavailable))
                state.loading -> EmptyBox(stringResource(R.string.storage_loading))
            }
            if (state.allowed) ActionButton(stringResource(R.string.storage_refresh), { gallery.storage.refresh() })
            state.data?.let { usage ->
                val measured = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
                    .withZone(ZoneId.systemDefault()).format(Instant.parse(usage.measuredAt))
                MutedText(stringResource(R.string.storage_measured, measured))
                Usage(stringResource(R.string.storage_files), usage.blobs)
                if (usage.blobs.total == 0L) EmptyBox(stringResource(R.string.storage_empty))
                Text(stringResource(R.string.storage_table, storageSize(usage.tableEstimate)), Modifier.padding(top = 16.dp))
            }
        },
    ) {
        state.data?.let { usage ->
            items(usage.albums.sortedByDescending { it.total }, key = { "album:${it.id}" }) { album ->
                Usage(album.title, album.files)
            }
            item(key = "unassigned") { Usage(stringResource(R.string.storage_unassigned), usage.unassigned) }
        }
    }
}

@Composable
private fun Usage(title: String, usage: MediaUsage) {
    Column(Modifier.padding(vertical = 12.dp)) {
        Text(title, fontWeight = FontWeight.Bold)
        Text(stringResource(R.string.storage_total, storageSize(usage.total)))
        Text(stringResource(R.string.storage_originals, storageSize(usage.original)))
        Text(stringResource(R.string.storage_previews, storageSize(usage.preview)))
        Text(stringResource(R.string.storage_thumbnails, storageSize(usage.thumbnail)))
    }
}

internal fun storageSize(bytes: Long): String {
    val units = listOf("B", "KiB", "MiB", "GiB", "TiB")
    var value = bytes.toDouble()
    var unit = 0
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit++
    }
    val format = NumberFormat.getNumberInstance().apply { maximumFractionDigits = 2 }
    return "${format.format(value)} ${units[unit]}"
}
