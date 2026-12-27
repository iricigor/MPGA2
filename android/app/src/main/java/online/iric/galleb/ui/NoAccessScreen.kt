package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.ui.theme.AppearanceSelector

/** Tells a user who is not a member of any album how to get access. */
@Composable
fun NoAccessScreen(gallery: GalleryViewModel, account: Account, onSignOut: () -> Unit, onDemo: () -> Unit) {
    GalleryPage(
        onRefresh = gallery.albums::refresh,
        top = {
            HeaderRow(onSignOut)
            AppearanceSelector()
            PageTitle(stringResource(R.string.no_access_title))
            Text(stringResource(R.string.no_access_account, account.displayEmail()))
            Text(stringResource(R.string.no_access_advice), Modifier.padding(top = 16.dp))
            FlowRow(Modifier.padding(top = 24.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ActionButton(stringResource(R.string.try_again), onClick = { gallery.albums.refresh() }, isPrimary = true)
                ActionButton(stringResource(R.string.sign_out), onSignOut)
                ActionButton(stringResource(R.string.demo_instead), onDemo)
            }
        },
    )
}
