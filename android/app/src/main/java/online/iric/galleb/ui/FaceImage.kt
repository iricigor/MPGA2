package online.iric.galleb.ui

import android.graphics.Bitmap
import android.graphics.Matrix
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.transformations
import coil3.size.Precision
import coil3.size.Size
import coil3.transform.Transformation
import kotlin.math.max
import online.iric.galleb.R
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FacePhoto
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.versionOf
import online.iric.galleb.ui.theme.palette

/** A smaller face would be blurred in the thumbnail of its photo. */
private const val SMALL_FACE = 0.2

/** The longest side of a photo's preview, in pixels. */
private const val PREVIEW_SIDE = 2048

/** The side of a cropped face, in pixels. */
private const val FACE_SIDE = 320

/**
 * The marked face of a person, cut out of a photo that the user may see anyway. The name stands next to it.
 *
 * @param face where the face is, or null when nobody marked it.
 * @param attempt tries a failed image again when it changes.
 */
@Composable
fun FaceImage(albumId: String, face: FacePhoto?, images: ImageLoader, attempt: Int, modifier: Modifier = Modifier) {
    val area = face?.area
    val context = LocalContext.current
    var hasFailed by remember(face, attempt) { mutableStateOf(false) }
    val request = remember(albumId, face) {
        if (face == null || area == null) return@remember null
        val variant = if (max(area.width, area.height) < SMALL_FACE) PhotoVariant.Preview else PhotoVariant.Thumbnail
        ImageRequest.Builder(context)
            .data(PhotoImage(albumId, face.photoId, variant, version = versionOf(face.editVersion)))
            .size(Size(PREVIEW_SIDE, PREVIEW_SIDE))
            // Never enlarges the thumbnail first.
            .precision(Precision.INEXACT)
            .transformations(FaceTransformation(area))
            .build()
    }
    Box(modifier.clip(CircleShape).background(palette.subtle), contentAlignment = Alignment.Center) {
        if (request == null || hasFailed) {
            CompositionLocalProvider(LocalContentColor provides palette.muted) { AppSymbol(R.drawable.person) }
        } else {
            AsyncImage(
                request, contentDescription = null, images, Modifier.fillMaxSize(),
                onError = { hasFailed = true },
                contentScale = ContentScale.Crop,
            )
        }
    }
}

private class FaceTransformation(private val area: FaceArea) : Transformation() {
    override val cacheKey = "face-${area.x}-${area.y}-${area.width}-${area.height}"

    override suspend fun transform(input: Bitmap, size: Size): Bitmap {
        val crop = area.cropOf(input.width, input.height)
        val scale = (FACE_SIDE / crop.side.toFloat()).coerceAtMost(1f)
        return Bitmap.createBitmap(
            input, crop.left, crop.top, crop.side, crop.side,
            Matrix().apply { setScale(scale, scale) }, true,
        )
    }
}
