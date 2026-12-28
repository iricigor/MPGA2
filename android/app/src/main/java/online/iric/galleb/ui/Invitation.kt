package online.iric.galleb.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Member

/** The gallery sends no email, so an admin passes on the message for someone who has not signed in yet. */
@Composable
fun InvitationButtons(album: Album, member: Member, enabled: Boolean) {
    val context = LocalContext.current
    val link = GalleryLink(album.id)
    val message = stringResource(R.string.invitation_message, member.name, album.title, member.email, link.address)
    val copied = stringResource(if (link.isDemo) R.string.invitation_copied_demo else R.string.invitation_copied, member.name)
    val copy = stringResource(R.string.invitation_copy_named, member.name)
    val share = stringResource(R.string.invitation_share_named, member.name)
    QuietButton(
        stringResource(R.string.invitation_copy), { context.copy(message, copied) },
        Modifier.semantics { contentDescription = copy }, enabled,
    )
    QuietButton(
        stringResource(R.string.invitation_share), { context.share(message, link.isDemo) },
        Modifier.semantics { contentDescription = share }, enabled,
    )
}
