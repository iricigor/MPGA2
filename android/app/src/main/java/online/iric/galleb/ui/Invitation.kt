package online.iric.galleb.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.knownName

/** The gallery sends no email, so an admin passes on the message for someone who has not signed in yet. */
@Composable
fun InvitationButtons(album: Album, member: Member, enabled: Boolean) =
    InvitationButtons(listOf(album.id to album.title), member.knownName, member.email, enabled)

/**
 * @param albums the IDs and titles of the albums that the message is about.
 * @param name null when only the [email] is known.
 */
@Composable
fun InvitationButtons(albums: List<Pair<String, String>>, name: String?, email: String, enabled: Boolean = true) {
    val context = LocalContext.current
    val links = albums.map { (id, title) -> title to GalleryLink(id) }
    val isDemo = links.any { (_, link) -> link.isDemo }
    val greeting = if (name == null) stringResource(R.string.invitation_greeting) else stringResource(R.string.invitation_greeting_named, name)
    val single = links.singleOrNull()
    val message = if (single != null) {
        stringResource(R.string.invitation_message, greeting, single.first, email, single.second.address)
    } else {
        stringResource(
            R.string.invitation_message_several, greeting, pluralStringResource(R.plurals.album_count, links.size, links.size), email,
            links.joinToString("\n") { (title, link) -> "“$title”:\n${link.address}\n" },
        )
    }
    val who = name ?: email
    val copied = when {
        !isDemo -> stringResource(R.string.invitation_copied, who)
        single != null -> stringResource(R.string.invitation_copied_demo)
        else -> stringResource(R.string.invitation_copied_demo_several)
    }
    val copy = stringResource(R.string.invitation_copy_named, who)
    val share = stringResource(R.string.invitation_share_named, who)
    QuietButton(
        stringResource(R.string.invitation_copy), { context.copy(message, copied) },
        Modifier.semantics { contentDescription = copy }, enabled,
    )
    QuietButton(
        stringResource(R.string.invitation_share), { context.share(message, isDemo) },
        Modifier.semantics { contentDescription = share }, enabled,
    )
}
