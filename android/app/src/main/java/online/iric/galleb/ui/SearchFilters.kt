package online.iric.galleb.ui

import android.content.res.Resources
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.InputChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.Collator
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import online.iric.galleb.R
import online.iric.galleb.gallery.AlbumPerson
import online.iric.galleb.gallery.SearchChoices
import online.iric.galleb.gallery.SearchFilter
import online.iric.galleb.gallery.SearchQuery
import online.iric.galleb.gallery.Uploader
import online.iric.galleb.ui.theme.palette

/** What the filters are called for the user. */
class FilterNames(
    private val resources: Resources,
    private val albums: List<OwnAlbum>,
    private val uploader: (id: String) -> Uploader?,
    private val person: (id: String) -> AlbumPerson?,
) {
    fun of(filter: SearchFilter, query: SearchQuery): String = when (filter) {
        SearchFilter.Album -> albums.find { it.album.id == query.albumId }
            ?.let { resources.getString(R.string.filter_album_label, it.album.title) }
            ?: resources.getString(R.string.filter_album_missing)
        SearchFilter.Period -> {
            val from = query.from.ifEmpty { null }?.let(resources::formatDate)
            val to = query.to.ifEmpty { null }?.let(resources::formatDate)
            when {
                from == null -> resources.getString(R.string.filter_to_label, to)
                to == null -> resources.getString(R.string.filter_from_label, from)
                from == to -> from
                else -> resources.getString(R.string.filter_period_label, from, to)
            }
        }
        SearchFilter.Uploader -> resources.getString(R.string.uploader_named, uploaderName(query.uploaderId))
        SearchFilter.Person -> person(query.personId)
            ?.let { resources.getString(R.string.filter_person_label, personName(it, query)) }
            ?: resources.getString(R.string.filter_person_missing)
        SearchFilter.Tag -> resources.getString(R.string.filter_tag_label, query.tag)
        SearchFilter.Camera -> resources.getString(R.string.filter_camera_label, query.camera)
        SearchFilter.Location -> resources.getString(R.string.filter_location)
        SearchFilter.Favorite -> resources.getString(R.string.filter_favorite)
    }

    fun uploaderName(id: String): String {
        val known = uploader(id) ?: return resources.getString(R.string.filter_uploader_missing)
        return if (known.isSelf) resources.getString(R.string.uploader_self) else known.name
    }

    fun personName(id: String, query: SearchQuery): String =
        person(id)?.let { personName(it, query) } ?: resources.getString(R.string.filter_person_missing)

    /** Connected people use the chosen album's name, and otherwise the page's name. */
    fun personName(person: AlbumPerson, query: SearchQuery): String {
        if (query.albumId.isNotEmpty()) {
            return person.people.firstOrNull { it.albumId == query.albumId }?.name ?: person.name
        }
        if (person.people.map { it.albumId }.distinct().size > 1) return person.name
        val album = albums.find { it.album.id == person.albumId }?.album?.title ?: resources.getString(R.string.filter_album_missing)
        return resources.getString(R.string.filter_person_in_album, person.name, album)
    }
}

/** The filters in use, which can be taken away one by one. */
@Composable
fun FilterLabels(query: SearchQuery, names: FilterNames, search: SearchController) {
    if (query.filters.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        query.filters.forEach { filter ->
            InputChip(
                selected = false,
                onClick = { search.change(filter.without) },
                label = { Text(names.of(filter, query)) },
                trailingIcon = { AppSymbol(R.drawable.close, stringResource(R.string.search_remove_filter), 18.dp) },
            )
        }
        if (query.filters.size > 1) {
            QuietButton(stringResource(R.string.search_clear_filters), { search.change(SearchQuery::withoutFilters) })
        }
    }
}

/**
 * The form with all filters. Each one works as soon as it changes.
 *
 * @param canFindFavorites whether the gallery service has favorites.
 * @param canFindPeople whether it knows the people in the photos.
 */
@Composable
fun FilterPanel(
    query: SearchQuery,
    albums: List<OwnAlbum>,
    names: FilterNames,
    search: SearchController,
    canFindFavorites: Boolean,
    canFindPeople: Boolean,
) {
    val loader = search.choices(query.albumId)
    val load by loader.state.collectAsStateWithLifecycle()
    val choices = load.data?.choices ?: SearchChoices()
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val field = Modifier.widthIn(min = 240.dp).weight(1f)
            Choice(
                stringResource(R.string.filter_album),
                stringResource(R.string.filter_album_any),
                albums.map { Option(it.album.id, it.album.title) },
                Option(query.albumId, stringResource(R.string.filter_album_missing)),
                field,
                search::chooseAlbum,
            )
            DayField(stringResource(R.string.filter_from), query.from, field) { day -> search.change { it.copy(from = day) } }
            DayField(stringResource(R.string.filter_to), query.to, field) { day -> search.change { it.copy(to = day) } }
            Choice(
                stringResource(R.string.property_uploader),
                stringResource(R.string.filter_uploader_any),
                choices.uploaders.map { Option(it.id, it.label()) },
                Option(query.uploaderId, names.uploaderName(query.uploaderId)),
                field,
            ) { chosen -> search.change { it.copy(uploaderId = chosen) } }
            if (canFindPeople) {
                val selectedPerson = choices.people.firstOrNull { person ->
                    person.id == query.personId || person.groupId == query.personId || person.people.any { it.id == query.personId }
                }?.id ?: search.person(query.personId)?.id ?: query.personId
                Choice(
                    stringResource(R.string.filter_person),
                    stringResource(R.string.filter_person_any),
                    choices.people.map { Option(it.id, names.personName(it, query)) }.sortedWith(compareBy(Collator.getInstance()) { it.label }),
                    Option(selectedPerson, names.personName(query.personId, query)),
                    field,
                ) { chosen -> search.change { it.copy(personId = chosen) } }
            }
            Choice(
                stringResource(R.string.filter_tag),
                stringResource(R.string.filter_tag_any),
                choices.tags.map { Option(it, it) },
                Option(query.tag, query.tag),
                field,
            ) { chosen -> search.change { it.copy(tag = chosen) } }
            Choice(
                stringResource(R.string.filter_camera),
                stringResource(R.string.filter_camera_any),
                choices.cameras.map { Option(it, it) },
                Option(query.camera, query.camera),
                field,
            ) { chosen -> search.change { it.copy(camera = chosen) } }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            CheckRow(stringResource(R.string.filter_location), query.hasLocation) { isOn ->
                search.change { it.copy(hasLocation = isOn) }
            }
            if (canFindFavorites) {
                CheckRow(stringResource(R.string.filter_favorite), query.isFavorite) { isOn ->
                    search.change { it.copy(isFavorite = isOn) }
                }
            }
        }
        val problem = load.problem
        if (problem != null) {
            MessageBox(stringResource(R.string.search_choices_problem, problem.text()), palette.error, Modifier.announced())
            ActionButton(stringResource(R.string.retry), { loader.refresh() })
        } else if (load.data?.isComplete != true) {
            MutedText(stringResource(R.string.search_choices_loading))
        }
    }
}

/**
 * @param any the label for no choice.
 * @param current is offered too when it is not among the [options].
 */
@Composable
private fun Choice(
    label: String,
    any: String,
    options: List<Option<String>>,
    current: Option<String>,
    modifier: Modifier,
    onSelect: (String) -> Unit,
) {
    val isKnown = current.value.isEmpty() || options.any { it.value == current.value }
    ChoiceField(
        label,
        listOf(Option("", any)) + (if (isKnown) emptyList() else listOf(current)) + options,
        current.value,
        onSelect,
        modifier,
    )
}

@Composable
fun CheckRow(label: String, isOn: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.heightIn(min = 48.dp).toggleable(isOn, role = Role.Checkbox, onValueChange = onChange),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Checkbox(isOn, onCheckedChange = null)
        Text(label)
    }
}

/** @param day as yyyy-mm-dd, or empty for any day. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DayField(label: String, day: String, modifier: Modifier, onChange: (String) -> Unit) {
    var isOpen by rememberSaveable { mutableStateOf(false) }
    val value = if (day.isEmpty()) stringResource(R.string.filter_day_any) else LocalResources.current.formatDate(day)
    Box(modifier) {
        OutlinedTextField(
            value,
            onValueChange = {},
            Modifier.fillMaxWidth().focusProperties { canFocus = false }.clearAndSetSemantics { },
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { AppSymbol(R.drawable.calendar) },
            singleLine = true,
        )
        // A text field takes the taps for itself.
        Box(
            Modifier.matchParentSize().clickable(role = Role.Button) { isOpen = true }
                .semantics { contentDescription = "$label: $value" },
        )
    }
    if (!isOpen) return
    val state = rememberDatePickerState(
        initialSelectedDateMillis = if (day.isEmpty()) null else LocalDate.parse(day).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        yearRange = 1800..LocalDate.now().year,
    )
    fun close(day: String) {
        isOpen = false
        onChange(day)
    }
    DatePickerDialog(
        onDismissRequest = { isOpen = false },
        confirmButton = {
            TextButton(
                onClick = {
                    state.selectedDateMillis?.let { close(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
                },
                enabled = state.selectedDateMillis != null,
            ) { Text(stringResource(R.string.done)) }
        },
        dismissButton = {
            if (day.isNotEmpty()) TextButton(onClick = { close("") }) { Text(stringResource(R.string.filter_day_any)) }
            TextButton(onClick = { isOpen = false }) { Text(stringResource(R.string.cancel)) }
        },
    ) { DatePicker(state) }
}
