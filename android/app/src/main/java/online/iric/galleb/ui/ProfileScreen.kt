package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import coil3.compose.AsyncImage
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.Provider
import online.iric.galleb.ui.theme.palette

/** @param usedProvider what the user signed in with, when that is known. */
@Composable
fun ProfileScreen(gallery: GalleryViewModel, header: Header, usedProvider: Provider?, onBack: () -> Unit) {
    LifecycleStartEffect(gallery) {
        gallery.albums.refresh()
        onStopOrDispose { }
    }
    val account = header.account
    GalleryPage(
        onRefresh = gallery.albums::refresh,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.return_to_gallery), onBack)
            PageTitle(stringResource(R.string.profile_title))
            val shape = RoundedCornerShape(14.dp)
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(palette.surface, shape)
                    .border(1.dp, palette.border, shape)
                    .padding(24.dp),
            ) {
                Avatar(account, gallery.images, 80.dp)
                Fact(stringResource(R.string.profile_name), account.displayName())
                Fact(stringResource(R.string.profile_email), account.displayEmail())
                Fact(stringResource(R.string.profile_provider), account.providerText(usedProvider))
                AlbumRoles(gallery, header.onSignOut)
            }
            UploaderSettings(gallery.views)
            OnThisDaySetting(gallery)
            ActionButton(stringResource(R.string.log_out), header.onSignOut, Modifier.padding(top = 20.dp))
            UpdateSection()
            LicensesLink(Modifier.padding(top = 20.dp))
        },
    )
}

@Composable
fun Avatar(account: Account, images: ImageLoader, size: Dp, modifier: Modifier = Modifier) =
    Avatar(account.displayName(), account.imageUrl, images, size, modifier)

/** The picture at [imageUrl], or initials without one. */
@Composable
fun Avatar(name: String, imageUrl: String?, images: ImageLoader, size: Dp, modifier: Modifier = Modifier) {
    var hasFailed by remember(imageUrl) { mutableStateOf(false) }
    Box(modifier.size(size).clip(CircleShape).background(palette.subtle), contentAlignment = Alignment.Center) {
        if (imageUrl == null || hasFailed) {
            Text(initials(name), fontSize = 28.8.sp * (size / 80.dp), fontWeight = FontWeight.SemiBold)
        } else {
            AsyncImage(
                model = imageUrl,
                contentDescription = stringResource(R.string.profile_avatar, name),
                imageLoader = images,
                modifier = Modifier.fillMaxSize(),
                onError = { hasFailed = true },
                contentScale = ContentScale.Crop,
            )
        }
    }
}

@Composable
fun Fact(label: String, value: String) {
    Column(Modifier.padding(top = 16.dp).semantics(mergeDescendants = true) { }) {
        Text(label, fontWeight = FontWeight.SemiBold)
        Text(value, Modifier.padding(top = 4.dp))
    }
}

@Composable
private fun AlbumRoles(gallery: GalleryViewModel, onSignOut: () -> Unit) {
    val albums by gallery.albums.state.collectAsStateWithLifecycle()
    Heading(stringResource(R.string.profile_roles), 24.sp, Modifier.padding(vertical = 20.dp))
    MutedText(stringResource(R.string.profile_roles_note), Modifier.padding(bottom = 16.dp))
    albums.problem?.let { ProblemMessage(it, onRetry = { gallery.albums.refresh() }, onSignOut) }
    val roles = albums.data?.mapNotNull { album -> album.details?.let { album.title to it.role } }
    when {
        roles == null -> if (albums.problem == null) MutedText(stringResource(R.string.loading_gallery), Modifier.announced())
        roles.isEmpty() -> Text(stringResource(R.string.profile_no_roles))
        else -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            roles.forEach { (album, role) -> Text(stringResource(R.string.profile_role, album, role.label())) }
        }
    }
}
