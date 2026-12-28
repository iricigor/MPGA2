package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import java.time.LocalDate
import java.time.format.TextStyle
import java.time.temporal.WeekFields
import online.iric.galleb.R
import online.iric.galleb.gallery.CalendarMonth
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.calendarMonth
import online.iric.galleb.gallery.calendarMonths
import online.iric.galleb.gallery.monthFor
import online.iric.galleb.gallery.weeksOf
import online.iric.galleb.ui.theme.palette

/**
 * The photos by day, one month at a time.
 *
 * @param date the date whose photos to open at first.
 */
@Composable
fun CalendarScreen(
    overview: OverviewViewModel,
    gallery: GalleryViewModel,
    header: Header,
    date: String?,
    onAlbum: (albumId: String, photoId: String) -> Unit,
    onBack: () -> Unit,
) {
    val state = overviewState(overview, gallery)
    val album = overviewAlbum(overview, gallery, state)
    val grid = rememberLazyGridState()
    var openedDate by rememberSaveable { mutableStateOf(date) }
    var chosenMonth by rememberSaveable { mutableStateOf<String?>(null) }
    val months = remember(state.photos) { calendarMonths(state.photos) }
    val month = chosenMonth ?: date?.let { monthFor(it, months) } ?: months.lastOrNull()
    val opened = remember(state.photos, openedDate) { state.photos.filter { it.date == openedDate } }
    val isGone = openedDate != null && opened.isEmpty() && state.isComplete && !state.isRunning
    LaunchedEffect(isGone) { if (isGone) openedDate = null }
    val shownDate = openedDate
    if (shownDate != null) {
        key(shownDate) {
            OpenedPhotosPage(
                overview, gallery, header, state, shownDate, opened,
                title = dateTitle(shownDate),
                facts = if (album == null) countFrom(opened) else joinFacts(photoCount(opened.size), album),
                back = stringResource(R.string.calendar),
                onBack = { openedDate = null },
                onAlbum,
            )
        }
        return
    }
    fun open(date: String) {
        // The latest month can change while more photos are read.
        chosenMonth = month
        openedDate = date
    }
    GalleryPage(
        onRefresh = overview.reader::refresh,
        state = grid,
        isLoaded = state.photos.isNotEmpty() || state.isComplete || state.problem != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            OverviewBack(album, onBack)
            PageTitle(stringResource(R.string.calendar), Modifier.padding(top = 8.dp, bottom = 8.dp))
            if (state.photos.isNotEmpty()) MutedText(if (album == null) countFrom(state.photos) else photoCount(state.photos.size))
            OverviewProgress(state, { overview.reader.refresh() }, header.onSignOut)
            if (month != null && months.isNotEmpty()) {
                val shown = remember(state.photos, month) { calendarMonth(state.photos, month) }
                Column(Modifier.align(Alignment.CenterHorizontally).widthIn(max = 640.dp)) {
                    MonthChoice(month, months, onChoose = { chosenMonth = it })
                    MonthGrid(month, shown, gallery.images, ::open)
                    if (shown.withoutDay.isNotEmpty()) UnknownDay(month, shown.withoutDay, gallery.images, ::open)
                    if (shown.withoutMonth.isNotEmpty()) UnknownDay(month.take(4), shown.withoutMonth, gallery.images, ::open)
                }
            } else if (state.isComplete && !state.isRunning) {
                EmptyState(stringResource(R.string.calendar_empty))
            }
        },
    )
}

@Composable
private fun countFrom(photos: List<OverviewPhoto>): String {
    val albums = photos.distinctBy { it.albumId }.size
    val count = photoCount(photos.size)
    return if (albums == 0) count else pluralStringResource(R.plurals.favorites_from, albums, count, albums)
}

/** Also tells what is not known about the date. */
@Composable
private fun dateTitle(date: String): String {
    val known = LocalResources.current.formatDate(date)
    return when (date.length) {
        4 -> stringResource(R.string.calendar_no_month, known)
        7 -> stringResource(R.string.calendar_no_day, known)
        else -> known
    }
}

/** Goes from one month with photos to another. */
@Composable
private fun MonthChoice(month: String, months: List<String>, onChoose: (String) -> Unit) {
    val resources = LocalResources.current
    val earlier = months.lastOrNull { it < month }
    val later = months.firstOrNull { it > month }
    Row(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 8.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Heading(resources.formatDate(month), 20.sp, Modifier.weight(1f).announced())
        IconAction(
            R.drawable.chevron_left,
            if (earlier == null) stringResource(R.string.calendar_first) else stringResource(R.string.calendar_earlier, resources.formatDate(earlier)),
            onClick = { earlier?.let(onChoose) },
            enabled = earlier != null,
        )
        IconAction(
            R.drawable.chevron_right,
            if (later == null) stringResource(R.string.calendar_last) else stringResource(R.string.calendar_later, resources.formatDate(later)),
            onClick = { later?.let(onChoose) },
            enabled = later != null,
        )
    }
    val options = remember(month, months, resources) {
        (months + month).distinct().sortedDescending().map { Option(it, resources.formatDate(it)) }
    }
    if (options.size > 1) ChoiceField(stringResource(R.string.calendar_go_to), options, month, onChoose, Modifier.padding(bottom = 12.dp))
}

@Composable
private fun MonthGrid(month: String, photos: CalendarMonth, images: ImageLoader, onOpen: (date: String) -> Unit) {
    val locale = LocalResources.current.locale
    val firstDay = WeekFields.of(locale).firstDayOfWeek
    val today = LocalDate.now().toString()
    Column(Modifier.padding(bottom = 12.dp), Arrangement.spacedBy(2.dp)) {
        // Screen readers get the whole date of each day.
        Row(Modifier.clearAndSetSemantics { }, Arrangement.spacedBy(2.dp)) {
            for (offset in 0L..6L) {
                Text(
                    firstDay.plus(offset).getDisplayName(TextStyle.SHORT_STANDALONE, locale),
                    Modifier.weight(1f),
                    color = palette.muted,
                    fontSize = 12.sp,
                    maxLines = 1,
                    textAlign = TextAlign.Center,
                )
            }
        }
        weeksOf(month, firstDay.value).forEach { week ->
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                week.forEach { date ->
                    val cell = Modifier.weight(1f).aspectRatio(1f)
                    val ofDay = photos.days[date].orEmpty()
                    when {
                        date == null -> Spacer(cell)
                        ofDay.isEmpty() -> EmptyDay(date, date == today, cell)
                        else -> Day(date, date == today, ofDay, images, { onOpen(date) }, cell)
                    }
                }
            }
        }
    }
}

private val dayShape = RoundedCornerShape(6.dp)

private fun dayNumber(date: String) = date.takeLast(2).trimStart('0')

@Composable
private fun dayName(date: String, isToday: Boolean): String {
    val name = LocalResources.current.formatDate(date)
    return if (isToday) stringResource(R.string.calendar_today, name) else name
}

/** Screen readers skip the days without photos, except for today. */
@Composable
private fun EmptyDay(date: String, isToday: Boolean, modifier: Modifier) {
    val name = dayName(date, isToday)
    Box(
        modifier.then(if (isToday) Modifier.border(2.dp, palette.accent, dayShape) else Modifier)
            .clearAndSetSemantics { if (isToday) contentDescription = name },
    ) {
        Text(
            dayNumber(date),
            Modifier.padding(horizontal = 6.dp, vertical = 4.dp),
            color = palette.muted,
            fontSize = 12.sp,
            fontWeight = if (isToday) FontWeight.Bold else null,
            lineHeight = 15.sp,
        )
    }
}

@Composable
private fun Day(date: String, isToday: Boolean, photos: List<OverviewPhoto>, images: ImageLoader, onOpen: () -> Unit, modifier: Modifier) {
    val description = stringResource(R.string.calendar_day, dayName(date, isToday), photoCount(photos.size))
    val latest = photos.last()
    Box(
        modifier.clip(dayShape).clickable(role = Role.Button, onClick = onOpen)
            .semantics(mergeDescendants = true) { contentDescription = description },
    ) {
        Thumbnail(PhotoImage(latest.albumId, latest.id, PhotoVariant.Thumbnail), images, Modifier.fillMaxSize())
        if (isToday) Box(Modifier.fillMaxSize().border(2.dp, palette.accent, dayShape))
        Text(
            dayNumber(date),
            Modifier.padding(3.dp).background(Color.Black.copy(alpha = 0.7f), CircleShape).padding(horizontal = 5.dp, vertical = 1.dp)
                .clearAndSetSemantics { },
            color = Color.White,
            fontSize = 12.sp,
            fontWeight = if (isToday) FontWeight.Bold else null,
            lineHeight = 15.sp,
        )
        PhotoCountBadge(photos.size, Modifier.align(Alignment.BottomEnd))
    }
}

/** The photos that cannot be put on a day. */
@Composable
private fun UnknownDay(date: String, photos: List<OverviewPhoto>, images: ImageLoader, onOpen: (date: String) -> Unit) =
    OverviewRow(photos.last(), dateTitle(date), photoCount(photos.size), images, onClick = { onOpen(date) })
