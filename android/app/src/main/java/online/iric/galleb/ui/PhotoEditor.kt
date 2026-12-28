package online.iric.galleb.ui

import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.scale
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.CropShape
import online.iric.galleb.gallery.MAX_ANGLE
import online.iric.galleb.gallery.NO_EDIT
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoEdit
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoSize
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.uprightSize
import online.iric.galleb.ui.theme.palette

/** The longest side of the photo on the screen, in pixels. The saved picture comes from the original. */
private const val LONGEST = 1600

/** Light and colors are measured on a small copy, because more pixels do not change the result. */
private const val MEASURED = 256

/** The unedited photo in the editor. */
private class EditedPhoto(val bitmap: Bitmap?, val failure: Throwable?)

/**
 * Changes how all members see a [photo], without changing the original.
 *
 * Takes the place of the photo viewer, so that a keyboard or a screen reader finds nothing behind it.
 */
@Composable
fun PhotoEditor(model: AlbumViewModel, gallery: GalleryViewModel, album: Album, photo: Photo, onClose: () -> Unit) {
    val editor = rememberSaveable(saver = EditorState.Saver) { EditorState(photo.edit ?: NO_EDIT) }
    val opened = rememberSaveable { photo.editVersion ?: 0 }
    var version by rememberSaveable { mutableIntStateOf(opened) }
    val state by model.mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.mutations.clear() }
    val theirs = (state.problem as? Problem.PhotoEdited)?.latest
    LaunchedEffect(theirs) { if (theirs != null) version = theirs.editVersion ?: 0 }

    var attempt by remember { mutableIntStateOf(0) }
    val picture = rememberPicture(gallery.images, photo.image(album.id, PhotoVariant.Unedited), attempt)
    val bitmap = picture?.bitmap
    LaunchedEffect(bitmap) {
        editor.photo = bitmap?.let { photo.uprightSize(PhotoSize(it.width, it.height)) }
    }
    val isReady = editor.photo != null && !state.busy

    fun close() {
        if (version != opened) model.page.reload()
        onClose()
    }

    fun save() {
        editor.drop()
        if (!editor.isChanged && version == opened) {
            close()
            return
        }
        val edit = editor.edit.takeIf { it != NO_EDIT }
        model.mutations.run(onSuccess = { model.editedPhotoId = photo.id; gallery.albums.reload() }) {
            model.edit(photo.id, edit, version)
            false
        }
    }

    BackHandler {
        when {
            state.busy -> Unit
            editor.isChanged -> editor.tell(R.string.edit_unsaved)
            else -> close()
        }
    }

    @Composable
    fun Tools(modifier: Modifier) {
        Column(
            modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (state.problem != null || state.busy) MutationMessage(model.mutations)
            if (theirs != null) ActionButton(stringResource(R.string.keep_theirs), ::close)
            HistoryButtons(editor, isReady)
            Segments(
                listOf(
                    Option(EditorTools.Shape, stringResource(R.string.edit_shape_tools)),
                    Option(EditorTools.Color, stringResource(R.string.edit_color_tools)),
                ),
                editor.tools,
                onSelect = { if (!state.busy) editor.choose(it) },
            )
            when (editor.tools) {
                EditorTools.Shape -> ShapeTools(editor, isReady)
                EditorTools.Color -> ColorTools(editor, isReady, onEnhance = { if (bitmap != null) editor.enhance(bitmap.measured()) })
            }
            MutedText(stringResource(R.string.edit_shared), Modifier.fillMaxWidth().padding(top = 4.dp))
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(palette.page).safeDrawingPadding()) {
        val height = maxHeight
        val isWide = maxWidth > height
        Column(Modifier.fillMaxSize()) {
            TopBar(photo.name, isSaving = state.busy, onCancel = ::close, onSave = ::save)
            val stage = @Composable { modifier: Modifier ->
                Box(modifier, contentAlignment = Alignment.Center) {
                    if (bitmap != null && editor.photo != null) EditorStage(editor, bitmap, isEnabled = isReady)
                    else Loading(photo.name, picture?.failure, onRetry = { attempt++ })
                    Notice(editor.message, Modifier.align(Alignment.BottomCenter))
                }
            }
            if (isWide) {
                Row(Modifier.weight(1f)) {
                    stage(Modifier.weight(1f).fillMaxSize())
                    Tools(Modifier.width(360.dp))
                }
            } else {
                stage(Modifier.weight(1f).fillMaxWidth())
                Tools(Modifier.fillMaxWidth().heightIn(max = height * 0.6f))
            }
        }
    }
}

/** @return null while the picture is loading. */
@Composable
private fun rememberPicture(images: ImageLoader, image: PhotoImage, attempt: Int): EditedPhoto? {
    val context = LocalContext.current
    var picture by remember { mutableStateOf<EditedPhoto?>(null) }
    LaunchedEffect(image, attempt) {
        picture = null
        // Only a picture in ordinary memory lets the app measure its colors.
        val request = ImageRequest.Builder(context).data(image).size(LONGEST).allowHardware(false).build()
        picture = when (val result = images.execute(request)) {
            is SuccessResult -> EditedPhoto(withContext(Dispatchers.Default) { result.image.toBitmap() }, null)
            is ErrorResult -> EditedPhoto(null, result.throwable)
        }
    }
    return picture
}

/** The colors of a small copy. */
private fun Bitmap.measured(): IntArray {
    val factor = MEASURED.toFloat() / max(width, height)
    val small = if (factor >= 1) this else scale(
        (width * factor).roundToInt().coerceAtLeast(1), (height * factor).roundToInt().coerceAtLeast(1),
    )
    return IntArray(small.width * small.height).also { small.getPixels(it, 0, small.width, 0, 0, small.width, small.height) }
}

@Composable
private fun TopBar(name: String, isSaving: Boolean, onCancel: () -> Unit, onSave: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        QuietButton(stringResource(R.string.cancel), onCancel, enabled = !isSaving)
        Column(Modifier.weight(1f)) {
            Heading(stringResource(R.string.edit_photo), 17.6.sp, color = palette.text)
            Text(name, color = palette.muted, fontSize = 13.6.sp, overflow = TextOverflow.Ellipsis, maxLines = 1)
        }
        ActionButton(stringResource(if (isSaving) R.string.saving else R.string.save), onSave, isPrimary = true, enabled = !isSaving)
    }
}

@Composable
private fun Loading(name: String, failure: Throwable?, onRetry: () -> Unit) {
    if (failure == null) {
        MutedText(stringResource(R.string.edit_loading), Modifier.announced())
        return
    }
    Column(
        Modifier.padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            stringResource(R.string.photo_problem, name, imageProblem(failure)),
            Modifier.announced(), color = palette.text, textAlign = TextAlign.Center,
        )
        ActionButton(stringResource(R.string.try_again), onRetry)
    }
}

/** Tells everybody what they cannot see, and people with a screen reader what an action did. */
@Composable
private fun Notice(message: EditorMessage?, modifier: Modifier) {
    val text = message?.let {
        if (it.value == null) stringResource(it.text) else stringResource(it.text, it.value)
    }.orEmpty()
    if (message?.isVisible == true) {
        Text(
            text,
            modifier
                .padding(8.dp)
                .background(photoOverlay, RoundedCornerShape(8.dp))
                .padding(horizontal = 14.dp, vertical = 10.dp)
                .announced(),
            color = Color.White,
            fontSize = 14.4.sp,
            textAlign = TextAlign.Center,
        )
    } else {
        Box(
            modifier.size(1.dp).semantics {
                liveRegion = LiveRegionMode.Polite
                contentDescription = text
            },
        )
    }
}

@Composable
private fun HistoryButtons(editor: EditorState, isReady: Boolean) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        IconAction(R.drawable.undo, stringResource(R.string.edit_undo), editor::undo, enabled = isReady && editor.history.canUndo)
        IconAction(R.drawable.redo, stringResource(R.string.edit_redo), editor::redo, enabled = isReady && editor.history.canRedo)
        CompareButton(editor, isReady)
        IconAction(R.drawable.repeat, stringResource(R.string.edit_reset), editor::reset, enabled = isReady && editor.edit != NO_EDIT)
    }
}

/** Shows the original while it is held. A screen reader cannot hold it, and switches instead. */
@Composable
private fun CompareButton(editor: EditorState, isReady: Boolean) {
    val description = stringResource(R.string.edit_compare)
    val action = stringResource(if (editor.isComparing) R.string.edit_compare_stop else R.string.edit_compare_start)
    val interactions = remember { MutableInteractionSource() }
    val isEnabled = isReady && editor.edit != NO_EDIT
    val holding = if (!isEnabled) Modifier else Modifier
        .pointerInput(editor) {
            awaitEachGesture {
                awaitFirstDown().consume()
                editor.compare(true)
                try {
                    do {
                        val event = awaitPointerEvent()
                        event.changes.forEach { it.consume() }
                    } while (event.changes.any { it.pressed })
                } finally {
                    editor.compare(false)
                }
            }
        }
        .onFocusChanged { if (!it.isFocused) editor.compare(false) }
        .onKeyEvent {
            if (it.key != Key.Spacebar && it.key != Key.Enter && it.key != Key.DirectionCenter) return@onKeyEvent false
            editor.compare(it.type == KeyEventType.KeyDown)
            true
        }
        .focusable(interactionSource = interactions)
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .background(if (editor.isComparing) palette.subtle else Color.Transparent)
            .indication(interactions, LocalIndication.current)
            .then(holding)
            .semantics(mergeDescendants = true) {
                role = Role.Button
                contentDescription = description
                if (isEnabled) onClick(action) {
                    editor.compare(!editor.isComparing)
                    true
                } else disabled()
            },
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(LocalContentColor provides if (isEnabled) palette.text else palette.text.copy(alpha = 0.38f)) {
            AppSymbol(R.drawable.compare)
        }
    }
}

@Composable
private fun ShapeTools(editor: EditorState, isReady: Boolean) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ActionButton(stringResource(R.string.edit_rotate_left), editor::turnLeft, enabled = isReady, icon = R.drawable.rotate_left)
        ActionButton(stringResource(R.string.edit_rotate_right), editor::turnRight, enabled = isReady, icon = R.drawable.rotate_right)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        val angle = editor.edit.angle
        IconAction(
            R.drawable.minus, stringResource(R.string.edit_straighten_left), { editor.straighten(-1) },
            enabled = isReady && angle > -MAX_ANGLE,
        )
        Setting(
            R.string.edit_straighten, angle, MAX_ANGLE, isReady,
            onShow = { editor.show(editor.edit.copy(angle = it)) }, onKeep = editor::keep,
            Modifier.weight(1f), shown = stringResource(R.string.edit_degrees, signed(angle)),
        )
        IconAction(
            R.drawable.plus, stringResource(R.string.edit_straighten_right), { editor.straighten(1) },
            enabled = isReady && angle < MAX_ANGLE,
        )
    }
    val description = stringResource(R.string.edit_crop_shape)
    Segments(
        listOf(
            Option(CropShape.Free, stringResource(R.string.edit_crop_free)),
            Option(CropShape.Original, stringResource(R.string.edit_crop_original)),
            Option(CropShape.Square, stringResource(R.string.edit_crop_square)),
            Option(CropShape.FourToThree, stringResource(R.string.edit_crop_four_three)),
            Option(CropShape.SixteenToNine, stringResource(R.string.edit_crop_sixteen_nine)),
        ),
        editor.shape,
        onSelect = { if (isReady) editor.choose(it) },
        Modifier.horizontalScroll(rememberScrollState()).semantics { contentDescription = description },
    )
}

@Composable
private fun ColorTools(editor: EditorState, isReady: Boolean, onEnhance: () -> Unit) {
    ActionButton(stringResource(R.string.edit_enhance), onEnhance, enabled = isReady, icon = R.drawable.enhance)

    @Composable
    fun ColorSetting(@StringRes name: Int, value: Int, change: PhotoEdit.(Int) -> PhotoEdit) = Setting(
        name, value, 100, isReady, onShow = { editor.show(editor.edit.change(it)) }, onKeep = editor::keep, Modifier.fillMaxWidth(),
    )
    ColorSetting(R.string.edit_brightness, editor.edit.brightness) { copy(brightness = it) }
    ColorSetting(R.string.edit_contrast, editor.edit.contrast) { copy(contrast = it) }
    ColorSetting(R.string.edit_saturation, editor.edit.saturation) { copy(saturation = it) }
}

/**
 * A slider that goes both ways from zero.
 *
 * @param limit the largest value, and with a minus the smallest one.
 * @param onShow is called for every step of a movement, and [onKeep] at its end.
 */
@Composable
private fun Setting(
    @StringRes name: Int,
    value: Int,
    limit: Int,
    enabled: Boolean,
    onShow: (Int) -> Unit,
    onKeep: () -> Unit,
    modifier: Modifier,
    shown: String = signed(value),
) {
    val label = stringResource(name)
    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp).clearAndSetSemantics { }, Arrangement.SpaceBetween) {
            Text(label, color = palette.text, fontSize = 14.4.sp)
            Text(shown, color = palette.muted, fontSize = 14.4.sp)
        }
        Slider(
            value = value.toFloat(),
            onValueChange = { if (it.roundToInt() != value) onShow(it.roundToInt()) },
            modifier = Modifier.heightIn(max = 36.dp).semantics {
                contentDescription = label
                stateDescription = shown
            },
            enabled = enabled,
            valueRange = -limit.toFloat()..limit.toFloat(),
            onValueChangeFinished = onKeep,
        )
    }
}
