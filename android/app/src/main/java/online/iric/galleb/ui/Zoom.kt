package online.iric.galleb.ui

import androidx.compose.foundation.gestures.animateZoomBy
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.times
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import coil3.request.ImageRequest
import kotlinx.coroutines.launch
import online.iric.galleb.R
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant

private const val MAX_SCALE = 5f
private const val DOUBLE_TAP_SCALE = 2.5f

/** How much a photo is enlarged, and how far it is moved from the center of the space it has. */
@Stable
class Zoom {
    var scale by mutableFloatStateOf(1f)
        private set
    var offset by mutableStateOf(Offset.Zero)
        private set

    /** A photo that is enlarged by a hair still counts as fitting, so that it can be swiped away. */
    val isActive by derivedStateOf { scale > 1.01f }

    fun reset() {
        scale = 1f
        offset = Offset.Zero
    }

    /**
     * Enlarges the photo by [factor] around [centroid], which stays under the fingers, and moves it by [pan].
     *
     * @param photo the size that the photo has while it is not enlarged.
     * @param stage the space for the photo.
     */
    fun change(centroid: Offset, factor: Float, pan: Offset, photo: Size, stage: Size) {
        val next = (scale * factor).coerceIn(1f, MAX_SCALE)
        val point = if (centroid.isSpecified) centroid - stage.center else Offset.Zero
        val moved = point + pan - (point - offset) * (next / scale)
        val reachX = reach(photo.width * next, stage.width)
        val reachY = reach(photo.height * next, stage.height)
        scale = next
        offset = Offset(moved.x.coerceIn(-reachX, reachX), moved.y.coerceIn(-reachY, reachY))
    }

    /** How far the photo can move before its edge leaves the edge of the space. */
    private fun reach(photo: Float, stage: Float): Float = maxOf(0f, (photo - stage) / 2)
}

/**
 * Shows a whole photo, or tells why it cannot be shown.
 *
 * @param zoom enlarges the photo with two fingers or a double tap. Null while the photo is not in front.
 * @param onTap receives the horizontal fraction of the stage tapped once.
 * @param onLoaded tells whether the photo itself is shown, rather than a smaller image of it or nothing.
 * @param overlay lies on the photo once it is shown, and gets the place that the photo has on its stage.
 */
@Composable
fun ZoomablePhoto(
    image: PhotoImage,
    name: String,
    images: ImageLoader,
    zoom: Zoom?,
    onTap: (Float) -> Unit,
    onLoaded: (Boolean) -> Unit = {},
    overlay: (@Composable (photo: Rect, stage: Size) -> Unit)? = null,
) {
    val context = LocalContext.current
    var attempt by remember(image) { mutableIntStateOf(0) }
    var state by remember(image, attempt) { mutableStateOf<AsyncImagePainter.State>(AsyncImagePainter.State.Empty) }
    var stage by remember { mutableStateOf(Size.Zero) }
    val isLoaded = state is AsyncImagePainter.State.Success
    LaunchedEffect(image, isLoaded) { onLoaded(isLoaded) }
    val request = remember(image) {
        // The gallery already shows a smaller image of this photo, but that is the edited one.
        val known = when (image.variant) {
            PhotoVariant.Unedited -> null
            PhotoVariant.Original -> PhotoVariant.Preview
            else -> PhotoVariant.Thumbnail
        }
        ImageRequest.Builder(context)
            .data(image)
            .size(coil3.size.Size.ORIGINAL)
            .placeholderMemoryCacheKey(known?.let { image.copy(variant = it).cacheKey })
            .build()
    }
    val gestures =
        if (zoom == null) Modifier
        else Modifier.zoomGestures(zoom, onTap, photo = { fittedSize(state, stage) }, stage = { stage })
    Box(
        Modifier.fillMaxSize().clipToBounds().onSizeChanged { stage = it.toSize() }.then(gestures),
        contentAlignment = Alignment.Center,
    ) {
        val failure = state as? AsyncImagePainter.State.Error
        if (failure == null) {
            AsyncImage(
                model = request,
                contentDescription = name,
                imageLoader = images,
                modifier = Modifier.fillMaxSize().graphicsLayer {
                    if (zoom == null) return@graphicsLayer
                    scaleX = zoom.scale
                    scaleY = zoom.scale
                    translationX = zoom.offset.x
                    translationY = zoom.offset.y
                },
                onState = { state = it },
                contentScale = ContentScale.Fit,
            )
            if (state is AsyncImagePainter.State.Loading) CircularProgressIndicator()
            if (overlay != null && isLoaded && !stage.isEmpty()) overlay(placeOf(state, stage, zoom), stage)
        } else {
            Column(
                // Leaves room for the buttons at the sides.
                Modifier.padding(horizontal = 72.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    stringResource(R.string.photo_problem, name, imageProblem(failure.result.throwable)),
                    Modifier.announced(),
                    textAlign = TextAlign.Center,
                )
                ToolButton(stringResource(R.string.retry), onClick = { attempt++ })
            }
        }
    }
}

private fun fittedSize(state: AsyncImagePainter.State, stage: Size): Size {
    val photo = state.painter?.intrinsicSize ?: return stage
    return if (photo.isSpecified) photo * ContentScale.Fit.computeScaleFactor(photo, stage) else stage
}

private fun placeOf(state: AsyncImagePainter.State, stage: Size, zoom: Zoom?): Rect {
    val size = fittedSize(state, stage) * (zoom?.scale ?: 1f)
    val center = stage.center + (zoom?.offset ?: Offset.Zero)
    return Rect(center - Offset(size.width / 2, size.height / 2), size)
}

@Composable
private fun Modifier.zoomGestures(zoom: Zoom, onTap: (Float) -> Unit, photo: () -> Size, stage: () -> Size): Modifier {
    val scope = rememberCoroutineScope()
    val tap by rememberUpdatedState(onTap)
    val transformation = rememberTransformableState { centroid, factor, pan, _ ->
        zoom.change(centroid, factor, pan, photo(), stage())
    }
    return pointerInput(zoom) {
        // A press can wake slideshow controls before the single tap is confirmed.
        var tapAtPress = tap
        detectTapGestures(
            onPress = { tapAtPress = tap },
            onTap = { tapAtPress(it.x / size.width) },
            onDoubleTap = { point ->
                val factor = if (zoom.isActive) 1 / zoom.scale else DOUBLE_TAP_SCALE
                scope.launch { transformation.animateZoomBy(factor, centroid = point) }
            },
        )
    }.transformable(transformation, canPan = { zoom.isActive })
}
