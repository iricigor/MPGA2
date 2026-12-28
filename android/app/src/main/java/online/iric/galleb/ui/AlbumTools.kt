package online.iric.galleb.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Role

/** Pages of an album that open from its details. */
enum class AlbumTool { RecycleBin, Duplicates }

/** Leads to the tools. Older gallery services have none of them. */
@Composable
fun AlbumTools(details: AlbumDetails, onOpen: (AlbumTool) -> Unit) {
    if (details.binDays == 0) return
    val note = if (details.role == Role.Admin) R.string.bin_note_admin else R.string.bin_note_contributor
    Tool(stringResource(R.string.bin_title), stringResource(note, details.binDays), stringResource(R.string.bin_open)) {
        onOpen(AlbumTool.RecycleBin)
    }
    Tool(stringResource(R.string.duplicates_title), stringResource(R.string.duplicates_note), stringResource(R.string.duplicates_find)) {
        onOpen(AlbumTool.Duplicates)
    }
}

@Composable
private fun Tool(title: String, note: String, action: String, onOpen: () -> Unit) {
    Heading(title, 20.sp, Modifier.padding(top = 40.dp, bottom = 8.dp))
    MutedText(note, Modifier.padding(bottom = 12.dp))
    ActionButton(action, onOpen)
}

@Composable
fun AlbumToolPage(
    tool: AlbumTool, model: AlbumViewModel, gallery: GalleryViewModel, page: AlbumPage, header: Header, onBack: () -> Unit,
) {
    val close = {
        model.mutations.clear()
        onBack()
    }
    BackHandler(onBack = close)
    LaunchedEffect(model) { model.mutations.clear() }
    when (tool) {
        AlbumTool.RecycleBin -> RecycleBinPage(model, gallery, page.album, header, close)
        AlbumTool.Duplicates -> DuplicatesPage(model, gallery, page, header, close)
    }
}
