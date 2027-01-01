package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Uploader
import online.iric.galleb.ui.theme.palette

/** The uploader that the grid may show, which is nobody where the settings or missing records leave it out. */
fun Photo.uploaderInGrid(view: UploaderView, othersOnly: Boolean): Uploader? =
    uploader?.takeUnless { view == UploaderView.Never || it.isSelf && othersOnly }

/** Lies on a photo of the grid. A finger neither hovers nor focuses, so only the setting for always shows it there. */
@Composable
fun UploaderBadge(
    photo: Photo,
    views: ViewSettings,
    images: ImageLoader,
    interactions: InteractionSource,
    modifier: Modifier,
) {
    val uploader = photo.uploaderInGrid(views.uploaderView, views.uploaderOthersOnly) ?: return
    val isHovered by interactions.collectIsHoveredAsState()
    val isFocused by interactions.collectIsFocusedAsState()
    if (views.uploaderView == UploaderView.Hover && !isHovered && !isFocused) return
    val name = uploader.label()
    val description = stringResource(R.string.uploader_named, name)
    Row(
        modifier
            .padding(4.dp)
            .background(Color.Black.copy(alpha = 0.65f), CircleShape)
            .padding(start = 3.dp, top = 3.dp, end = 9.dp, bottom = 3.dp)
            .clearAndSetSemantics { contentDescription = description },
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        Picture(uploader, images, 20.dp)
        Text(name, color = Color.White, fontSize = 12.8.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Who added the photo and when, whatever the settings say. */
@Composable
fun UploadFacts(photo: Photo, images: ImageLoader) {
    val unknown = stringResource(R.string.uploader_unknown)
    Property(stringResource(R.string.property_uploader)) {
        val uploader = photo.uploader
        if (uploader == null) {
            Text(if (photo.hasDetails) unknown else stringResource(R.string.uploader_loading))
        } else {
            Row(Modifier.padding(top = 4.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                Picture(uploader, images, 28.dp)
                Text(uploader.label())
            }
        }
    }
    Property(stringResource(R.string.property_uploaded), LocalResources.current.formatMoment(photo.uploadedAt) ?: unknown)
}

@Composable
fun Uploader.label() = if (isSelf) stringResource(R.string.uploader_self) else name

/** Says nothing to screen readers, since the name is next to it. */
@Composable
fun Picture(uploader: Uploader, images: ImageLoader, size: Dp) {
    CompositionLocalProvider(LocalContentColor provides palette.text) {
        Avatar(uploader.name, uploader.imageUrl.ifEmpty { null }, images, size, Modifier.clearAndSetSemantics { })
    }
}

@Composable
fun UploaderSettings(views: ViewSettings) {
    Heading(stringResource(R.string.uploader_setting), 20.sp, Modifier.padding(top = 28.dp, bottom = 8.dp))
    Column(Modifier.fillMaxWidth().selectableGroup()) {
        for ((view, label) in listOf(
            UploaderView.Hover to R.string.uploader_hover,
            UploaderView.Always to R.string.uploader_always,
            UploaderView.Never to R.string.uploader_never,
        )) {
            val isSelected = views.uploaderView == view
            SettingRow(
                stringResource(label),
                Modifier.selectable(isSelected, role = Role.RadioButton) { views.uploaderView = view },
            ) { RadioButton(isSelected, onClick = null) }
        }
    }
    val isEnabled = views.uploaderView != UploaderView.Never
    SettingRow(
        stringResource(R.string.uploader_others_only),
        Modifier.toggleable(views.uploaderOthersOnly, isEnabled, Role.Checkbox) { views.uploaderOthersOnly = it },
        isEnabled,
    ) { Checkbox(views.uploaderOthersOnly, onCheckedChange = null, enabled = isEnabled) }
    MutedText(stringResource(R.string.uploader_note), Modifier.padding(top = 4.dp))
}

@Composable
internal fun SettingRow(label: String, modifier: Modifier, isEnabled: Boolean = true, control: @Composable () -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        control()
        Text(label, color = if (isEnabled) Color.Unspecified else palette.muted)
    }
}
