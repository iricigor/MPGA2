package online.iric.galleb.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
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
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import online.iric.galleb.R
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant

/** The photos of this day in earlier years. Nothing appears when there are none, or when the user hid them. */
@Composable
internal fun OnThisDay(gallery: GalleryViewModel, onDay: (date: String) -> Unit) {
    val isAvailable by gallery.overview.isAvailable.collectAsStateWithLifecycle()
    if (!isAvailable || !gallery.views.showsOnThisDay) return
    LifecycleStartEffect(gallery) {
        gallery.overview.recall(LocalDate.now())
        onStopOrDispose { }
    }
    val photos by gallery.overview.memories.collectAsStateWithLifecycle()
    val albums by gallery.albums.state.collectAsStateWithLifecycle()
    val days = remember(photos, albums.data) {
        // The user can have lost access to an album since then.
        val open = albums.data.orEmpty().filter { it.details != null }.mapTo(mutableSetOf()) { it.id }
        photos.filter { it.albumId in open }.groupBy { it.date }.toSortedMap(reverseOrder()).toList()
    }
    if (days.isEmpty()) return
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Heading(stringResource(R.string.on_this_day), 20.sp, Modifier.weight(1f))
        QuietButton(stringResource(R.string.on_this_day_hide), onClick = { gallery.views.showsOnThisDay = false })
    }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 16.dp), Arrangement.spacedBy(12.dp)) {
        val resources = LocalResources.current
        val shape = RoundedCornerShape(8.dp)
        days.forEach { (date, ofDay) ->
            val years = LocalDate.now().year - date.take(4).toInt()
            Column(Modifier.width(144.dp).clip(shape).clickable(role = Role.Button) { onDay(date) }) {
                Box(Modifier.size(144.dp).clip(shape)) {
                    val first = ofDay.first()
                    Thumbnail(PhotoImage(first.albumId, first.id, PhotoVariant.Thumbnail), gallery.images, Modifier.fillMaxSize())
                    if (ofDay.size > 1) PhotoCountBadge(ofDay.size, Modifier.align(Alignment.BottomEnd))
                }
                Text(pluralStringResource(R.plurals.years_ago, years, years), Modifier.padding(top = 6.dp), fontWeight = FontWeight.SemiBold)
                MutedText(joinFacts(resources.formatDate(date), photoCount(ofDay.size)), Modifier.padding(bottom = 4.dp))
            }
        }
    }
}

/** Brings the photos of this day back after the user hid them. */
@Composable
internal fun OnThisDaySetting(gallery: GalleryViewModel) {
    val isAvailable by gallery.overview.isAvailable.collectAsStateWithLifecycle()
    if (!isAvailable) return
    val views = gallery.views
    Heading(stringResource(R.string.on_this_day), 20.sp, Modifier.padding(top = 28.dp, bottom = 8.dp))
    SettingRow(
        stringResource(R.string.on_this_day_setting),
        Modifier.toggleable(views.showsOnThisDay, role = Role.Checkbox) { views.showsOnThisDay = it },
    ) { Checkbox(views.showsOnThisDay, onCheckedChange = null) }
    MutedText(stringResource(R.string.on_this_day_note), Modifier.padding(top = 4.dp))
}
