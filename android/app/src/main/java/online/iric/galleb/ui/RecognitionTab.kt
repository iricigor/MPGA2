package online.iric.galleb.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Role as MemberRole
import online.iric.galleb.gallery.canEdit
import online.iric.galleb.ui.theme.palette

/** Whether this user can scan photos of the album, and name the faces that recognition finds. */
val AlbumDetails.canRecognize: Boolean
    get() = role.canEdit && recognition?.let { it.on && it.isSupported } == true

/** The scan, or how to get one. Everybody who may not tag people sees nothing of it. */
@Composable
fun RecognitionTop(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    details: AlbumDetails,
    photos: List<Photo>,
    onSignOut: () -> Unit,
) {
    val rules = details.recognition ?: return
    val isAdmin = details.role == MemberRole.Admin
    when {
        !details.role.canEdit -> Unit
        !rules.isSupported -> if (rules.on || isAdmin) {
            MutedText(stringResource(R.string.recognition_old_app), Modifier.padding(bottom = 16.dp))
        }
        rules.on -> ScanBar(model, gallery, album, photos, canNameAll = details.faces?.connect == true, onSignOut)
        isAdmin && photos.isNotEmpty() -> Invitation(model, album)
    }
}

@Composable
private fun Invitation(model: AlbumViewModel, album: Album) {
    var isAsking by rememberSaveable { mutableStateOf(false) }
    Bar(stringResource(R.string.recognition_invitation)) {
        ActionButton(
            stringResource(R.string.recognition_set_up),
            onClick = {
                model.mutations.clear()
                isAsking = true
            },
        )
    }
    if (isAsking) TurnOnDialog(model, album, onClose = { isAsking = false })
}

/** @param canNameAll whether the user may name the faces in all photos, and not only in those that they may describe. */
@Composable
private fun ScanBar(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    canNameAll: Boolean,
    onSignOut: () -> Unit,
) {
    val recognition = model.recognition
    val context = LocalContext.current
    val resources = LocalResources.current
    val state by gallery.scans.state.collectAsStateWithLifecycle()
    val scan = state?.takeIf { it.isRunning && it.source === gallery.api }
    val waiting = recognition.waiting(photos)
    val canScan = recognition.canScan ?: when {
        photos.any { it.description?.canEdit == true } -> true
        photos.all { it.hasDetails } -> false
        else -> null
    }
    // Only an older gallery service leaves this to the details.
    val needsDetails = photos.any { !it.hasDetails } && (!canNameAll || recognition.pending != null && waiting == 0 && canScan == null)
    val detailsProblem = if (needsDetails) loadAllDetails(model, photos) else null
    val problem = recognition.loadProblem ?: detailsProblem
    when {
        scan != null && scan.album.id == album.id -> {
            ScanCard(scan, gallery.scans)
            MutedText(stringResource(R.string.scan_running), Modifier.padding(top = 8.dp, bottom = 16.dp))
        }
        waiting > 0 -> Bar(pluralStringResource(R.plurals.scan_pending, waiting, waiting)) {
            ActionButton(
                stringResource(R.string.scan_start),
                onClick = {
                    if (!gallery.scans.start(gallery.api, album, photos)) context.tell(resources.getString(R.string.scan_busy))
                },
                isPrimary = true,
            )
        }
        recognition.pending != null && canScan != null -> {
            Bar(stringResource(if (canScan) R.string.scan_up_to_date else R.string.scan_no_photos))
        }
        problem == null -> Bar(stringResource(R.string.scan_looking))
    }
    if (problem != null) {
        ProblemMessage(
            problem,
            onRetry = {
                recognition.refresh()
                if (detailsProblem != null) model.everything.refresh()
            },
            onSignOut,
        )
    }
}

@Composable
private fun Bar(text: String, action: @Composable () -> Unit = {}) {
    val shape = RoundedCornerShape(12.dp)
    FlowRow(
        Modifier
            .padding(bottom = 16.dp)
            .fillMaxWidth()
            .border(1.dp, palette.border, shape)
            .heightIn(min = 56.dp)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, Modifier.padding(end = 16.dp).announced())
        action()
    }
}

/** Some faces next to each other. */
class BundleRow(val bundles: List<FaceBundle>, val columns: Int, val first: Int)

class BundleRows(val suggested: List<BundleRow>, val unnamed: List<BundleRow>, val once: List<BundleRow>, val onceCount: Int)

fun bundleRows(bundles: FaceBundles, width: Dp): BundleRows {
    val columns = faceColumns(width)
    fun rows(list: List<FaceBundle>) =
        list.chunked(columns).mapIndexed { index, row -> BundleRow(row, columns, first = index * columns + 1) }
    return BundleRows(rows(bundles.suggested), rows(bundles.unnamed), rows(bundles.once), bundles.once.size)
}

/**
 * The faces without a name, below the people. A guess never looks like a fact: it has a question mark, a dashed line and
 * a section of its own.
 *
 * @param showsOnce whether the faces that look like no other are visible.
 */
fun LazyGridScope.bundleCards(
    rows: BundleRows,
    albumId: String,
    images: ImageLoader,
    attempt: Int,
    showsOnce: Boolean,
    onShowOnce: (Boolean) -> Unit,
    onOpen: (FaceBundle) -> Unit,
) {
    fun section(name: String, title: @Composable () -> Unit, list: List<BundleRow>, isOpen: Boolean = true) {
        if (list.isEmpty()) return
        item(key = "$name-title", contentType = "title") { title() }
        if (!isOpen) return
        items(list, key = { "$name-${it.bundles.first().key}" }, contentType = { "people" }) { row ->
            FaceRow(row.bundles, row.columns) { index, bundle, modifier ->
                BundleCard(bundle, row.first + index, albumId, images, attempt, onOpen = { onOpen(bundle) }, modifier)
            }
        }
    }
    section("suggested", { SectionTitle(R.string.recognition_suggestions, R.string.recognition_suggestions_about) }, rows.suggested)
    section("unnamed", { SectionTitle(R.string.recognition_unnamed, R.string.recognition_unnamed_about) }, rows.unnamed)
    section("once", { OnceTitle(rows.onceCount, showsOnce, onShowOnce) }, rows.once, isOpen = showsOnce)
}

@Composable
internal fun SectionTitle(title: Int, about: Int) {
    Column(Modifier.padding(top = 32.dp, bottom = 16.dp), Arrangement.spacedBy(4.dp)) {
        Heading(stringResource(title), 20.sp)
        MutedText(stringResource(about))
    }
}

@Composable
private fun OnceTitle(count: Int, isOpen: Boolean, onOpen: (Boolean) -> Unit) {
    Row(
        Modifier
            .padding(top = 24.dp, bottom = 8.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button) { onOpen(!isOpen) }
            .semantics {
                if (isOpen) collapse { onOpen(false); true } else expand { onOpen(true); true }
            }
            .heightIn(min = 48.dp)
            .fillMaxWidth(),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        AppSymbol(if (isOpen) R.drawable.chevron_down else R.drawable.chevron_right)
        Text(stringResource(R.string.recognition_once, count), fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun BundleCard(
    bundle: FaceBundle,
    number: Int,
    albumId: String,
    images: ImageLoader,
    attempt: Int,
    onOpen: () -> Unit,
    modifier: Modifier,
) {
    val photos = pluralStringResource(R.plurals.photos, bundle.photoCount, bundle.photoCount)
    val title = bundle.person?.let { stringResource(R.string.recognition_guess, it.name) } ?: stringResource(R.string.recognition_add_name)
    val from = bundle.from?.let { stringResource(R.string.recognition_from, it.albumTitle) }
    val spoken = if (bundle.person != null) listOfNotNull(title, from).joinToString(" ") else stringResource(R.string.recognition_add_name_to, number)
    Column(
        modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button, onClick = onOpen)
            .semantics { contentDescription = "$spoken, $photos" }
            .padding(vertical = 8.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val image = Modifier.padding(bottom = 8.dp)
        FaceImage(
            albumId, bundle.best.photo, images, attempt,
            (if (bundle.person != null) image.dashedCircle(palette.muted) else image).size(88.dp),
        )
        Text(
            title,
            color = if (bundle.person != null) Color.Unspecified else palette.accent,
            fontStyle = FontStyle.Italic,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            overflow = TextOverflow.Ellipsis,
            maxLines = 2,
        )
        if (from != null) {
            Text(from, color = palette.muted, fontSize = 14.4.sp, textAlign = TextAlign.Center, overflow = TextOverflow.Ellipsis, maxLines = 2)
        }
        MutedText(photos)
    }
}

/** Marks the picture of a face as a guess. */
internal fun Modifier.dashedCircle(color: Color) = drawBehind {
    val line = 2.dp.toPx()
    drawCircle(
        color,
        size.minDimension / 2 + line * 1.5f,
        Offset(size.width / 2, size.height / 2),
        style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(line * 3, line * 2))),
    )
}

/** One row of cards in the grid of the album, which has a single column. */
@Composable
internal fun <T> FaceRow(entries: List<T>, columns: Int, card: @Composable (index: Int, entry: T, modifier: Modifier) -> Unit) {
    Row(Modifier.padding(bottom = CardGap), Arrangement.spacedBy(CardGap)) {
        entries.forEachIndexed { index, entry -> card(index, entry, Modifier.weight(1f)) }
        repeat(columns - entries.size) { Spacer(Modifier.weight(1f)) }
    }
}
