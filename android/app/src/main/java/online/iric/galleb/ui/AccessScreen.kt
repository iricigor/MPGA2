package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.Collator
import online.iric.galleb.R
import online.iric.galleb.gallery.AccessFilter
import online.iric.galleb.gallery.LoadedMembers
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.PersonAccess
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.byPerson
import online.iric.galleb.gallery.matching
import online.iric.galleb.gallery.withVisibleAccess
import online.iric.galleb.ui.theme.palette

/**
 * Who has access to the albums where the user is Contributor or Admin.
 *
 * @param onAlbum shows the people of an album.
 */
@Composable
fun AccessScreen(gallery: GalleryViewModel, header: Header, onAlbum: (id: String) -> Unit, onBack: () -> Unit) {
    val listing by gallery.listing.collectAsStateWithLifecycle()
    val state by gallery.access.state.collectAsStateWithLifecycle()
    val visible = remember(listing.data) { listing.data?.withVisibleAccess() }
    LifecycleStartEffect(gallery, visible) {
        if (visible == null) gallery.albums.refresh() else gallery.access.load(visible)
        onStopOrDispose { }
    }

    var text by rememberSaveable { mutableStateOf("") }
    var albumId by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf<Role?>(null) }
    var invitedOnly by rememberSaveable { mutableStateOf(false) }

    val data = state.data
    val people = remember(data) { data?.albums.orEmpty().byPerson() }
    val albums = remember(data) { data?.all.orEmpty() }
    val filter = AccessFilter(text, albumId.takeIf { id -> albums.any { it.id == id } }.orEmpty(), role, invitedOnly)
    val shown = remember(people, filter) { people.matching(filter) }
    val counts = remember(people) { people.associate { it.email to it.albums.size } }

    GalleryPage(
        onRefresh = gallery::refreshAccess,
        isLoaded = data != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.return_to_gallery), onBack)
            PageTitle(stringResource(R.string.access_title))
            MutedText(stringResource(R.string.access_intro), Modifier.padding(bottom = 12.dp))
            val problem = listing.problem
            when {
                visible == null && problem != null ->
                    ProblemMessage(problem, onRetry = { gallery.albums.refresh() }, header.onSignOut)
                visible == null -> EmptyBox(stringResource(R.string.loading_gallery))
                data == null -> EmptyBox(loadingText(state.waiting))
                albums.isEmpty() -> EmptyBox(stringResource(R.string.access_none))
                else -> {
                    Filters(
                        filter, albums,
                        onText = { text = it }, onAlbum = { albumId = it }, onRole = { role = it }, onInvitedOnly = { invitedOnly = it },
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(summary(people.size, shown.size, filter.isActive, data), Modifier.padding(vertical = 12.dp).announced())
                        if (filter.isActive) {
                            QuietButton(stringResource(R.string.search_clear_filters), {
                                text = ""
                                albumId = ""
                                role = null
                                invitedOnly = false
                            })
                        }
                    }
                    if (data.failed.isNotEmpty()) Failures(data, state.waiting, { gallery.access.retry() }, header.onSignOut)
                }
            }
        },
    ) {
        {
            if (visible != null && data != null) {
                items(shown, key = { "person:${it.email}" }) { Person(it, counts[it.email] ?: it.albums.size, onAlbum) }
                if (shown.any { person -> person.albums.any { it.isPending } }) {
                    item(key = "invited") { Fact(stringResource(R.string.invited), stringResource(R.string.invited_meaning)) }
                }
            }
        }
    }
}

/** Also those that failed, so that a filter for one of them is kept. */
private val LoadedMembers.all: List<NamedAlbum>
    get() = (albums.map { it.album } + failed.map { it.album }).sortedWith(compareBy(Collator.getInstance()) { it.title })

@Composable
private fun loadingText(albums: Int) = pluralStringResource(R.plurals.access_loading, albums, albums)

/** Never passes off an incomplete list as complete. */
@Composable
private fun summary(total: Int, shown: Int, isFiltered: Boolean, data: LoadedMembers): String {
    if (data.albums.isEmpty()) return stringResource(R.string.access_nothing_loaded)
    val isComplete = data.failed.isEmpty()
    return when {
        !isFiltered ->
            pluralStringResource(if (isComplete) R.plurals.access_count else R.plurals.access_count_loaded, total, total)
        shown == 0 -> stringResource(if (isComplete) R.string.access_no_match else R.string.access_no_match_loaded)
        else -> pluralStringResource(
            if (isComplete) R.plurals.access_match else R.plurals.access_match_loaded,
            shown, shown, pluralStringResource(R.plurals.access_people, total, total),
        )
    }
}

@Composable
private fun Filters(
    filter: AccessFilter,
    albums: List<NamedAlbum>,
    onText: (String) -> Unit,
    onAlbum: (String) -> Unit,
    onRole: (Role?) -> Unit,
    onInvitedOnly: (Boolean) -> Unit,
) {
    val focus = LocalFocusManager.current
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        val field = Modifier.widthIn(min = 240.dp).weight(1f)
        OutlinedTextField(
            filter.text,
            onText,
            field,
            label = { Text(stringResource(R.string.access_person)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        )
        ChoiceField(
            stringResource(R.string.filter_album),
            listOf(Option("", stringResource(R.string.filter_album_any))) + albums.map { Option(it.id, it.title) },
            filter.albumId,
            onAlbum,
            field,
        )
        ChoiceField(
            stringResource(R.string.member_role),
            listOf(Option<Role?>(null, stringResource(R.string.access_any_role))) + Role.entries.map { Option(it, it.label()) },
            filter.role,
            onRole,
            field,
        )
        CheckRow(stringResource(R.string.access_invited_only), filter.invitedOnly, onInvitedOnly)
    }
}

/** Names every album that is missing in the list. */
@Composable
private fun Failures(data: LoadedMembers, waiting: Int, onRetry: () -> Unit, onSignOut: () -> Unit) {
    val count = data.failed.size
    val reasons = data.failed.map { "${it.album.title}: ${it.problem.text()}" }
    MessageBox(
        (listOf(pluralStringResource(R.plurals.access_incomplete, count, count)) + reasons).joinToString("\n"),
        palette.error,
        Modifier.announced(),
    )
    FlowRow(
        Modifier.padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        ActionButton(stringResource(R.string.retry), onRetry, enabled = waiting == 0)
        if (data.failed.any { it.problem is Problem.SignedOut }) ActionButton(stringResource(R.string.sign_in_again), onSignOut)
        if (waiting > 0) MutedText(loadingText(waiting), Modifier.announced())
    }
}

/** @param count how many albums the person has without the filters. */
@Composable
private fun Person(person: PersonAccess, count: Int, onAlbum: (id: String) -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        val name = person.name ?: person.email
        Text(
            if (person.isSelf) stringResource(R.string.access_you, name) else name,
            Modifier.padding(top = 12.dp),
            fontWeight = FontWeight.SemiBold,
        )
        if (person.name != null) MutedText(person.email)
        if (person.albums.size < count) {
            MutedText(pluralStringResource(R.plurals.access_partial, count, person.albums.size, count))
        }
        person.albums.forEach { access ->
            Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                LinkButton(access.album.title, { onAlbum(access.album.id) }, Modifier.weight(1f, fill = false))
                Text(
                    joinFacts(access.role.label(), if (access.isPending) stringResource(R.string.invited) else null),
                    Modifier.padding(start = 8.dp),
                )
            }
        }
        HorizontalDivider(Modifier.padding(top = 8.dp), color = palette.border)
    }
}
