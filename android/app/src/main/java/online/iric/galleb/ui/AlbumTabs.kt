package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.Role
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.gallery.knownName
import online.iric.galleb.gallery.localDay
import online.iric.galleb.ui.theme.palette

/** Who can open the album. Its admins also decide about that here. */
@Composable
fun AlbumPeople(model: AlbumViewModel, gallery: GalleryViewModel, album: Album) {
    val members by model.members.state.collectAsStateWithLifecycle()
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    val canManage = album.details?.role == Role.Admin
    val albums by gallery.listing.collectAsStateWithLifecycle()
    val managed = albums.data.orEmpty().filter { it.details?.role == Role.Admin }
    var adding by rememberSaveable { mutableStateOf(false) }
    var inviting by rememberSaveable { mutableStateOf(false) }
    var removing by rememberSaveable { mutableStateOf<String?>(null) }
    val resources = LocalResources.current
    LaunchedEffect(model) { model.members.refresh() }
    SectionHeading(stringResource(R.string.people_with_access)) {
        if (canManage) {
            // One item of the heading, so that both buttons move below it together.
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                // Narrow enough for a row on a phone that is 360 dp wide.
                val sidePadding = if (managed.size > 1) 12.dp else 18.dp
                ActionButton(
                    stringResource(R.string.add_member), { adding = true },
                    isPrimary = true, enabled = !mutation.busy, sidePadding = sidePadding,
                )
                if (managed.size > 1) {
                    ActionButton(
                        stringResource(R.string.add_to_albums), { inviting = true },
                        enabled = !mutation.busy, sidePadding = sidePadding,
                    )
                }
            }
        }
    }
    MutedText(stringResource(R.string.members_notice), Modifier.padding(bottom = 8.dp))
    members.problem?.let {
        MessageBox(it.text(), palette.error, Modifier.announced())
        ActionButton(stringResource(R.string.retry), { model.members.refresh() }, Modifier.padding(vertical = 8.dp))
    }
    if (members.data == null && members.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
    members.data.orEmpty().forEach { member ->
        Person(
            member,
            canManage = canManage && !member.isSelf,
            enabled = !mutation.busy,
            onRole = { role -> model.mutations.run { gallery.api.setRole(album.id, member, role); false } },
            onRemove = { removing = member.id },
        ) {
            if (member.isPending) InvitationButtons(album, member, enabled = !mutation.busy)
        }
    }
    if (members.data.orEmpty().any { it.isPending }) Fact(stringResource(R.string.invited), stringResource(R.string.invited_meaning))
    Role.entries.reversed().forEach { Fact(it.label(), it.meaning()) }

    if (adding) MemberEditor(
        model.mutations, album.title, members.data.orEmpty(), gallery.isDemo, onClose = { adding = false },
    ) { input, close ->
        var added: Member? = null
        model.mutations.run(onSuccess = close, messageOf = { added?.addedText(resources) }) {
            added = gallery.api.addMember(album.id, input)
            false
        }
    }
    if (inviting) InviteDialogs(
        model.invitations, managed, album.id, members.data?.find { it.isSelf }?.email, gallery.isDemo, onClose = { inviting = false },
    )
    val target = members.data?.find { it.id == removing }
    val remove = { message: String? ->
        if (target != null) model.mutations.run(onSuccess = { removing = null }, message) {
            gallery.api.removeMember(album.id, target)
            false
        }
    }
    if (target?.isPending == true) ConfirmDeletion(
        stringResource(R.string.invitation_cancel_question, target.name), model.mutations, { removing = null }, gallery.isDemo,
        text = stringResource(R.string.invitation_cancel_text),
        isPermanent = false,
        confirm = R.string.invitation_cancel,
        dismiss = R.string.invitation_keep,
    ) { remove(resources.getString(R.string.invitation_cancelled, target.name)) }
    else if (target != null) ConfirmDeletion(
        stringResource(R.string.remove_member_named, target.name), model.mutations, { removing = null }, gallery.isDemo,
    ) { remove(null) }
}

/** @param actions stand between the role and the button that takes the access away. */
@Composable
private fun Person(
    member: Member,
    canManage: Boolean,
    enabled: Boolean,
    onRole: (Role) -> Unit,
    onRemove: () -> Unit,
    actions: @Composable () -> Unit,
) {
    FlowRow(
        Modifier.fillMaxWidth().padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.padding(end = 16.dp)) {
            Text(joinFacts(member.name, if (member.isSelf) stringResource(R.string.current_user) else null), fontWeight = FontWeight.SemiBold)
            if (member.knownName != null) MutedText(member.email)
            if (member.isPending) {
                val date = localDay(member.addedAt)?.let { LocalResources.current.formatDate(it) }
                Text(if (date == null) stringResource(R.string.invited) else stringResource(R.string.invited_on, date), fontSize = 14.sp)
            }
        }
        if (canManage) {
            FlowRow(itemVerticalAlignment = Alignment.CenterVertically) {
                val role = stringResource(R.string.role_named, member.name, member.role.label())
                Dropdown(
                    member.role.label(),
                    Role.entries.reversed().map { Option(it, it.label()) },
                    onSelect = { if (it != member.role) onRole(it) },
                    selected = member.role,
                    description = role,
                    enabled = enabled,
                )
                actions()
                val remove = stringResource(
                    if (member.isPending) R.string.invitation_cancel_named else R.string.remove_member_action, member.name,
                )
                QuietButton(
                    stringResource(if (member.isPending) R.string.invitation_cancel else R.string.remove_member),
                    onRemove,
                    Modifier.semantics { contentDescription = remove },
                    enabled,
                )
            }
        } else {
            Text(member.role.label())
        }
    }
    HorizontalDivider(color = palette.border)
}

/** What a user with this role can do, in addition to the role before it. */
@Composable
fun Role.meaning(): String = stringResource(
    when (this) {
        Role.Admin -> R.string.role_admin_can
        Role.Contributor -> R.string.role_contributor_can
        Role.Reader -> R.string.role_reader_can
    },
)

@Composable
fun AlbumFacts(
    model: AlbumViewModel, gallery: GalleryViewModel, page: AlbumPage, onTool: (AlbumTool) -> Unit, onBack: () -> Unit,
) {
    val album = page.album
    val details = album.details ?: return
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    var editing by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    val notSet = stringResource(R.string.details_not_set)
    SectionHeading(stringResource(R.string.tab_details)) {
        if (details.role.canEdit) ActionButton(stringResource(R.string.edit_album), { editing = true }, enabled = !mutation.busy)
    }
    val date = page.dateLabel()
    Fact(
        stringResource(R.string.details_date),
        when {
            date.isEmpty() -> notSet
            details.date != null -> date
            else -> stringResource(R.string.details_date_estimated, date)
        },
    )
    Fact(stringResource(R.string.location), details.location.ifBlank { notSet })
    Fact(stringResource(R.string.description), details.description.ifBlank { notSet })
    localDay(details.createdAt)?.let { Fact(stringResource(R.string.details_created), LocalResources.current.formatDate(it)) }
    if (details.role.canEdit) AlbumTools(details, onTool)
    RecognitionFacts(model, album, details)
    PhotoSearchFacts(model, album, details, onSwitched = gallery::onPhotoSearchSwitched)
    if (details.role == Role.Admin) {
        Heading(stringResource(R.string.delete_this_album), 20.sp, Modifier.padding(top = 40.dp, bottom = 8.dp))
        MutedText(stringResource(R.string.delete_this_album_note), Modifier.padding(bottom = 12.dp))
        ActionButton(stringResource(R.string.delete_album), { deleting = true }, enabled = !mutation.busy)
    }
    if (editing) AlbumEditor(album, model.mutations, onClose = { editing = false }) { input, close ->
        model.mutations.run(onSuccess = { close(); gallery.albums.reload() }) {
            gallery.api.updateAlbum(album, input)
            false
        }
    }
    if (deleting) ConfirmDeletion(
        stringResource(R.string.delete_album_named, album.title), model.mutations, { deleting = false }, gallery.isDemo,
        text = if (details.binDays > 0) stringResource(R.string.delete_album_text) else null,
    ) {
        model.mutations.run(onSuccess = {
            deleting = false
            gallery.mutations.reportCleanup(model.mutations.state.value.cleanupPending)
            gallery.albums.reload()
            onBack()
        }) {
            gallery.api.deleteAlbum(album).cleanupPending
        }
    }
}

/** What recognition does in this album, and where an Admin turns it on and off. */
@Composable
private fun RecognitionFacts(model: AlbumViewModel, album: Album, details: AlbumDetails) {
    val rules = details.recognition ?: return
    val isAdmin = details.role == Role.Admin
    if (!rules.on && !isAdmin) return
    val mutation by model.mutations.state.collectAsStateWithLifecycle()
    // What the open dialog is about. The rules change before it closes.
    var switchesOn by rememberSaveable { mutableStateOf<Boolean?>(null) }
    Heading(stringResource(R.string.recognition), 20.sp, Modifier.padding(top = 40.dp, bottom = 8.dp))
    val text = when {
        !rules.on -> R.string.recognition_about_off
        isAdmin -> R.string.recognition_about_on_admin
        else -> R.string.recognition_about_on
    }
    MutedText(stringResource(text), Modifier.padding(bottom = 12.dp))
    if (!rules.isSupported) MutedText(stringResource(R.string.recognition_old_app), Modifier.padding(bottom = 12.dp))
    if (isAdmin && (rules.on || rules.isSupported)) {
        ActionButton(
            stringResource(if (rules.on) R.string.recognition_turn_off else R.string.recognition_turn_on),
            onClick = {
                model.mutations.clear()
                switchesOn = !rules.on
            },
            enabled = !mutation.busy,
        )
    }
    when (switchesOn) {
        true -> TurnOnDialog(model, album, onClose = { switchesOn = null })
        false -> TurnOffDialog(model, album, onClose = { switchesOn = null })
        null -> Unit
    }
}

@Composable
fun SectionHeading(text: String, action: @Composable () -> Unit = { }) {
    FlowRow(
        Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Heading(text, 20.sp)
        action()
    }
}