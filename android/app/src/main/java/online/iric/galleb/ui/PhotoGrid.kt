package online.iric.galleb.ui

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import kotlin.math.roundToInt
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.MatchStrength
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.ui.theme.palette

/** The space between photos. */
val PHOTO_GAP = 6.dp

/**
 * The photos that the user chose, to download or change them together.
 *
 * @property ids null while photos open when they are tapped.
 * @property onChange null where photos cannot be chosen.
 */
class Selection(val ids: Set<String>?, val onChange: ((Set<String>?) -> Unit)?) {
    fun toggle(photo: Photo) {
        val chosen = ids.orEmpty()
        onChange?.invoke(if (photo.id in chosen) chosen - photo.id else chosen + photo.id)
    }

    /** Adds all [photos], or removes them when they are chosen already. */
    fun toggle(photos: List<Photo>) {
        val chosen = ids.orEmpty()
        val all = photos.map { it.id }.toSet()
        onChange?.invoke(if (chosen.containsAll(all)) chosen - all else chosen + all)
    }
}

/**
 * @param album the one that a photo belongs to.
 * @param byYear whether the headings are years instead of months.
 * @param keyPrefix is needed when the page shows the same photo in another place too.
 * @param match how well a photo matches, where that matters.
 * @param current finds the latest details of a photo, when the [lines] are older than these.
 */
fun LazyGridScope.photos(
    lines: List<PhotoLine>,
    album: (Photo) -> Album,
    images: ImageLoader,
    attempt: Int,
    views: ViewSettings,
    selection: Selection,
    byYear: Boolean = false,
    keyPrefix: String = "",
    match: (Photo) -> MatchStrength? = { null },
    current: (Photo) -> Photo = { it },
    onOpen: (Photo) -> Unit,
) {
    items(
        lines,
        key = { line ->
            when (line) {
                is PhotoLine.Month -> "month:${line.period.key}"
                is PhotoLine.Row -> keyPrefix + line.photos.first().id
            }
        },
        contentType = { it::class },
    ) { line ->
        when (line) {
            is PhotoLine.Month -> PeriodHeading(line.period, album, selection, byYear)
            is PhotoLine.Row -> Row(
                Modifier.fillMaxWidth().padding(bottom = PHOTO_GAP).height(line.height.dp),
                Arrangement.spacedBy(PHOTO_GAP),
            ) {
                line.photos.forEach { photo ->
                    PhotoCell(
                        current(photo), album(photo).id, match(photo), images, attempt, views, selection, onOpen,
                        Modifier.width(line.width(photo).dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun PeriodHeading(period: Period<Photo>, album: (Photo) -> Album, selection: Selection, byYear: Boolean) {
    val resources = LocalResources.current
    val label = resources.periodLabel(period.key)
    val hint = remember(period, album, resources) {
        if (period.key == null) return@remember ""
        resources.estimateHint(period.items.mapNotNull { photo -> album(photo).details?.let { photoDate(photo, it) } })
    }
    Row(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Heading(label, 17.sp)
            MutedText(joinFacts(photoCount(period.items.size), hint))
        }
        if (selection.ids != null) {
            val description = stringResource(if (byYear) R.string.select_year_named else R.string.select_month_named, label)
            QuietButton(
                stringResource(if (byYear) R.string.select_year else R.string.select_month),
                onClick = { selection.toggle(period.items) },
                Modifier.semantics { contentDescription = description },
            )
        }
    }
}

/** What a screen reader says for the picture, also before the name is known. */
@Composable
fun Photo.spokenName(): String = name.ifEmpty { stringResource(R.string.photo) }

@Composable
private fun PhotoCell(
    photo: Photo,
    albumId: String,
    match: MatchStrength?,
    images: ImageLoader,
    attempt: Int,
    views: ViewSettings,
    selection: Selection,
    onOpen: (Photo) -> Unit,
    modifier: Modifier,
) {
    val isSelecting = selection.ids != null
    val isSelected = selection.ids?.contains(photo.id) == true
    val interactions = remember { MutableInteractionSource() }
    Box(
        modifier
            .fillMaxHeight()
            .clip(RoundedCornerShape(4.dp))
            .background(palette.subtle)
            .combinedClickable(
                interactions,
                LocalIndication.current,
                role = if (isSelecting) Role.Checkbox else Role.Button,
                onLongClickLabel = stringResource(R.string.select).takeIf { selection.onChange != null && !isSelecting },
                onLongClick = { selection.toggle(photo) }.takeIf { selection.onChange != null },
                onClick = { if (isSelecting) selection.toggle(photo) else onOpen(photo) },
            )
            .semantics { if (isSelecting) selected = isSelected },
    ) {
        // The details also bring the address of the thumbnail, so one that failed gets another chance.
        CroppedPhoto(photo.image(albumId, PhotoVariant.Thumbnail), photo.spokenName(), images, attempt to photo.details)
        if (isSelecting) {
            if (isSelected) Box(Modifier.matchParentSize().background(palette.accent.copy(alpha = 0.3f)))
            Box(
                Modifier
                    .padding(6.dp)
                    .size(24.dp)
                    .clip(CircleShape)
                    .background(if (isSelected) palette.accent else Color.Black.copy(alpha = 0.45f)),
                contentAlignment = Alignment.Center,
            ) {
                CompositionLocalProvider(LocalContentColor provides if (isSelected) palette.onAccent else Color.White) {
                    if (isSelected) AppSymbol(R.drawable.check, size = 18.dp)
                }
            }
        }
        UploaderBadge(photo, views, images, interactions, Modifier.align(Alignment.BottomStart))
        // A narrow photo shows them below each other.
        FlowRow(Modifier.align(Alignment.TopEnd), Arrangement.End, itemVerticalAlignment = Alignment.CenterVertically) {
            if (match != null) MatchBadge(match)
            if (photo.isFavorite == true) FavoriteBadge()
            ResponseBadge(photo)
        }
    }
}

@Composable
fun PhotoToolbar(periods: List<Period<Photo>>, views: ViewSettings, selection: Selection, onJump: (String?) -> Unit) {
    val resources = LocalResources.current
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (periods.size > 1) {
            Dropdown(
                stringResource(R.string.jump_to_date),
                periods.map { Option(it.key, resources.periodLabel(it.key)) },
                onJump,
            )
        }
        MenuButton(stringResource(R.string.view)) { ViewOptions(views) }
        Spacer(Modifier.weight(1f))
        if (selection.onChange != null) {
            if (selection.ids == null) {
                QuietButton(stringResource(R.string.select), onClick = { selection.onChange(emptySet()) })
            } else {
                val all = periods.flatMap { it.items }.map { it.id }.toSet()
                QuietButton(stringResource(R.string.select_all), onClick = { selection.onChange(all) })
            }
        }
    }
}

@Composable
private fun ViewOptions(views: ViewSettings) {
    val sizes = ViewSettings.PHOTO_SIZES
    val label = stringResource(R.string.thumbnail_size)
    val size = "${sizes.indexOf(views.photoSize) + 1}/${sizes.size}"
    Column(Modifier.width(260.dp).padding(horizontal = 16.dp, vertical = 4.dp)) {
        Text(label)
        Slider(
            value = sizes.indexOf(views.photoSize).toFloat(),
            onValueChange = { value ->
                val chosen = sizes[value.roundToInt()]
                if (chosen != views.photoSize) views.photoSize = chosen
            },
            modifier = Modifier.semantics {
                contentDescription = label
                stateDescription = size
            },
            valueRange = 0f..sizes.lastIndex.toFloat(),
            steps = sizes.size - 2,
        )
        Segments(
            listOf(
                Option(false, stringResource(R.string.whole_photo)),
                Option(true, stringResource(R.string.square_photo)),
            ),
            views.squarePhotos,
            onSelect = { views.squarePhotos = it },
            Modifier.padding(top = 4.dp, bottom = 8.dp),
        )
    }
}

/**
 * What the user can do with the chosen photos.
 *
 * @property onMove null when the photos cannot move. The same goes for the other actions.
 * @property onCorrect gives the faces of the shown person to somebody else.
 * @property onUntag takes the shown person off the photos.
 */
class SelectionActions(
    val onDownload: (() -> Unit)? = null,
    val onMove: (() -> Unit)? = null,
    val onDelete: (() -> Unit)? = null,
    val onEditTags: (() -> Unit)? = null,
    val onChangeDate: (() -> Unit)? = null,
    val onCorrect: (() -> Unit)? = null,
    val onUntag: (() -> Unit)? = null,
)

/** Takes the place of the usual bar while the user chooses photos. */
@Composable
fun SelectionBar(count: Int, actions: SelectionActions, onDone: () -> Unit) {
    val enabled = count > 0
    BarRow {
        IconAction(R.drawable.close, stringResource(R.string.done), onDone)
        Text(
            if (count == 0) stringResource(R.string.choose_photos) else stringResource(R.string.selected_photos, count),
            Modifier.weight(1f).padding(horizontal = 4.dp).announced(),
            fontWeight = FontWeight.SemiBold,
        )
        actions.onDownload?.let { IconAction(R.drawable.download, stringResource(R.string.download), it, enabled = enabled) }
        actions.onMove?.let { IconAction(R.drawable.move, stringResource(R.string.move), it, enabled = enabled) }
        actions.onDelete?.let { IconAction(R.drawable.delete, stringResource(R.string.delete), it, enabled = enabled) }
        val more = listOf(
            R.string.edit_tags to actions.onEditTags,
            R.string.change_date to actions.onChangeDate,
            R.string.person_correct to actions.onCorrect,
            R.string.person_untag to actions.onUntag,
        )
        if (more.any { it.second != null }) MoreActions(more, enabled)
    }
}

@Composable
private fun MoreActions(actions: List<Pair<Int, (() -> Unit)?>>, enabled: Boolean) {
    var isOpen by remember { mutableStateOf(false) }
    Box {
        IconAction(R.drawable.more, stringResource(R.string.more_actions), { isOpen = true }, enabled = enabled)
        DropdownMenu(isOpen, { isOpen = false }, containerColor = palette.surface) {
            actions.forEach { (label, onClick) ->
                if (onClick != null) {
                    MenuAction(stringResource(label)) {
                        isOpen = false
                        onClick()
                    }
                }
            }
        }
    }
}

/** Asks an editor for the dates that nobody recorded. */
@Composable
fun DatePrompt(count: Int, onSetDate: () -> Unit, onDismiss: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = 12.dp)
            .background(palette.surface, RoundedCornerShape(8.dp))
            .padding(start = 16.dp, top = 14.dp, end = 16.dp, bottom = 8.dp),
    ) {
        Text(stringResource(R.string.date_prompt), fontWeight = FontWeight.SemiBold)
        MutedText(pluralStringResource(R.plurals.date_prompt_reason, count, count), Modifier.padding(top = 4.dp, bottom = 8.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ActionButton(stringResource(R.string.set_date), onSetDate)
            QuietButton(stringResource(R.string.not_now), onDismiss)
        }
    }
}