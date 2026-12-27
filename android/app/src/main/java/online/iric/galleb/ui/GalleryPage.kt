package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.demoAccount
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import online.iric.galleb.ui.theme.palette
import online.iric.galleb.ui.theme.AppearanceToggle

/** What the header of every page needs. */
class Header(
    val account: Account,
    val onProfile: () -> Unit,
    val onSignOut: () -> Unit,
    val onStorage: (() -> Unit)? = null,
)

/**
 * The frame of a page, which loads again when pulled down.
 *
 * @param isLoaded whether the [items] are there.
 * @param top scrolls away together with the [items] below it.
 * @param items bring their own space between the rows.
 */
@Composable
fun GalleryPage(
    onRefresh: () -> Job,
    columns: GridCells = GridCells.Fixed(1),
    columnGap: Dp = 0.dp,
    state: LazyGridState = rememberLazyGridState(),
    isLoaded: Boolean = true,
    top: @Composable ColumnScope.() -> Unit,
    items: LazyGridScope.() -> Unit = {},
) {
    // After Android removed the app from memory, the grid would lose its place if it was shown without its items.
    val wasScrolled = remember { state.firstVisibleItemIndex > 0 || state.firstVisibleItemScrollOffset > 0 }
    val shownState = if (wasScrolled && !isLoaded) rememberLazyGridState() else state
    val scope = rememberCoroutineScope()
    var isPulled by remember { mutableStateOf(false) }
    val sides = WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
    val bottom = WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom).asPaddingValues().calculateBottomPadding()
    BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(sides)) {
        // Wide screens keep the content readable, and can still be scrolled from their edges.
        val margin = maxOf((maxWidth - 1120.dp) / 2, 0.dp) + if (maxWidth > 720.dp) 24.dp else 16.dp
        PullToRefreshBox(
            isRefreshing = isPulled,
            onRefresh = {
                scope.launch {
                    isPulled = true
                    onRefresh().join()
                    isPulled = false
                }
            },
        ) {
            key(shownState) {
                LazyVerticalGrid(
                    columns = columns,
                    modifier = Modifier.fillMaxSize(),
                    state = shownState,
                    contentPadding = PaddingValues(start = margin, end = margin, bottom = bottom + 32.dp),
                    horizontalArrangement = Arrangement.spacedBy(columnGap),
                ) {
                    item(key = "top", span = { GridItemSpan(maxLineSpan) }) { Column(content = top) }
                    items()
                }
            }
        }
    }
}

/** @param role the user's role in the album on this page. */
@Composable
fun PageHeader(header: Header, role: Role? = null) {
    val name = header.account.displayName()
    val profile =
        if (role == null) stringResource(R.string.header_profile, name)
        else stringResource(R.string.header_album_role, name, role.label())
    val description = "$profile. ${stringResource(R.string.open_profile)}"
    HeaderRow(header.onSignOut) {
        LinkButton(profile, header.onProfile, Modifier.semantics { contentDescription = description })
        header.onStorage?.let { LinkButton(stringResource(R.string.storage_title), it) }
    }
    val notice = if (header.account == demoAccount) R.string.demo_notice else R.string.members_notice
    MessageBox(stringResource(notice), palette.warning, Modifier.padding(bottom = 16.dp))
}

@Composable
fun HeaderRow(onSignOut: () -> Unit, profile: @Composable () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(20.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AppIcon()
                Text(stringResource(R.string.gallery_name), fontWeight = FontWeight.Bold)
            }
            profile()
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AppearanceToggle()
            ActionButton(stringResource(R.string.log_out), onSignOut)
        }
    }
}

/** Tells what went wrong, and offers what may help. */
@Composable
fun ProblemMessage(problem: Problem, onRetry: () -> Unit, onSignOut: () -> Unit) {
    MessageBox(problem.text(), palette.error, Modifier.announced())
    FlowRow(
        Modifier.padding(top = 8.dp, bottom = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ActionButton(stringResource(R.string.retry), onRetry)
        if (problem is Problem.SignedOut) ActionButton(stringResource(R.string.sign_in_again), onSignOut)
    }
}
