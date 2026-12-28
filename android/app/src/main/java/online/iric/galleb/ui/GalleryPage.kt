package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.ImageLoader
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.auth.Account
import online.iric.galleb.auth.demoAccount
import online.iric.galleb.gallery.Problem
import online.iric.galleb.ui.theme.palette
import online.iric.galleb.ui.theme.AppearanceToggle

/** What the bar above every page needs. */
class Header(
    val account: Account,
    val images: ImageLoader,
    val onMenu: () -> Unit,
    val onProfile: () -> Unit,
    val onSignOut: () -> Unit,
)

/**
 * The frame of a page, which loads again when pulled down.
 *
 * @param isLoaded whether the [items] are there.
 * @param grid changes the part of the page that scrolls.
 * @param bar stays above the page.
 * @param top scrolls away together with the [items] below it.
 * @param items bring their own space between the rows. They get the width of the page.
 */
@Composable
fun GalleryPage(
    onRefresh: () -> Job,
    columns: GridCells = GridCells.Fixed(1),
    columnGap: Dp = 0.dp,
    state: LazyGridState = rememberLazyGridState(),
    isLoaded: Boolean = true,
    grid: Modifier = Modifier,
    bar: @Composable () -> Unit,
    top: @Composable ColumnScope.() -> Unit,
    items: @Composable (width: Dp) -> LazyGridScope.() -> Unit = { {} },
) {
    // After Android removed the app from memory, the grid would lose its place if it was shown without its items.
    val wasScrolled = remember { state.firstVisibleItemIndex > 0 || state.firstVisibleItemScrollOffset > 0 }
    val shownState = if (wasScrolled && !isLoaded) rememberLazyGridState() else state
    val scope = rememberCoroutineScope()
    var isPulled by remember { mutableStateOf(false) }
    val sides = WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
    val bottom = WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom).asPaddingValues().calculateBottomPadding()
    Column(Modifier.fillMaxSize().windowInsetsPadding(sides)) {
        bar()
        BoxWithConstraints(Modifier.weight(1f)) {
            // Wide screens keep the content readable, and can still be scrolled from their edges.
            val margin = maxOf((maxWidth - 1120.dp) / 2, 0.dp) + if (maxWidth > 720.dp) 24.dp else 16.dp
            val width = maxWidth - margin * 2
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
                val content = items(width)
                key(shownState) {
                    LazyVerticalGrid(
                        columns = columns,
                        modifier = grid.fillMaxSize(),
                        state = shownState,
                        contentPadding = PaddingValues(start = margin, end = margin, bottom = bottom + 32.dp),
                        horizontalArrangement = Arrangement.spacedBy(columnGap),
                    ) {
                        item(key = "top", span = { GridItemSpan(maxLineSpan) }) { Column(content = top) }
                        content()
                    }
                }
            }
        }
    }
}

/** The menu, the name of the app and the profile. */
@Composable
fun PageBar(header: Header) {
    val profile = stringResource(R.string.header_profile, header.account.displayName())
    val description = "$profile. ${stringResource(R.string.open_profile)}"
    BarRow {
        IconAction(R.drawable.menu, stringResource(R.string.menu), header.onMenu)
        Brand(Modifier.weight(1f))
        AppearanceToggle()
        IconButton(header.onProfile, Modifier.size(48.dp).semantics { contentDescription = description }) {
            Avatar(header.account, header.images, 32.dp, Modifier.clearAndSetSemantics { })
        }
    }
}

/** The bar of a user who has nothing to open. */
@Composable
fun SignOutBar(onSignOut: () -> Unit) {
    BarRow {
        Brand(Modifier.weight(1f).padding(start = 8.dp))
        AppearanceToggle()
        ActionButton(stringResource(R.string.log_out), onSignOut)
    }
}

@Composable
fun BarRow(content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
fun Brand(modifier: Modifier = Modifier) {
    Row(modifier, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        AppIcon(28.dp)
        Text(stringResource(R.string.gallery_name), fontWeight = FontWeight.Bold)
    }
}

/** Reminds a user of the demo that nothing is kept. */
@Composable
fun DemoNotice(header: Header) {
    if (header.account == demoAccount) {
        MessageBox(stringResource(R.string.demo_notice), palette.warning, Modifier.padding(bottom = 8.dp))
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
