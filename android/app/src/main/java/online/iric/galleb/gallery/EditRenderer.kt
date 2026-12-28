package online.iric.galleb.gallery

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import androidx.core.graphics.createBitmap
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlin.math.max
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The picture that members see of an edited photo. */
class EditedPicture(val bytes: ByteArray, val width: Int, val height: Int)

/** A decoded picture together with how its file says that it has to be turned. */
private class StoredPicture(val bitmap: Bitmap, val turns: Int, val isFlipped: Boolean) {
    val size = PhotoSize(bitmap.width, bitmap.height).let { if (turns % 2 == 1) PhotoSize(it.height, it.width) else it }

    /** Where a place of the file is in the picture as people see it. */
    fun upright(place: PhotoPoint) = (0 until turns).fold(if (isFlipped) PhotoPoint(1 - place.x, place.y) else place) { point, _ ->
        PhotoPoint(1 - point.y, point.x)
    }
}

/**
 * Creates the picture of an edited photo as the gallery service does. Only the demo needs this, which has no service.
 *
 * @param photo the size of the photo as people see it.
 */
suspend fun renderEdit(file: StoredFile, photo: PhotoSize, edit: PhotoEdit): EditedPicture = withContext(Dispatchers.Default) {
    try {
        val result = edit.resultOf(photo)
        val stored = readPicture(file, longestCrop = edit.resultOf(photo, Int.MAX_VALUE).run { max(width, height) })
        val picture = createBitmap(result.width.toInt(), result.height.toInt())
        val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        // Repeating the outermost pixels keeps the edges from fading out.
        paint.shader = BitmapShader(stored.bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(edit.placeOf(stored, result))
        }
        if (edit.hasColors) paint.colorFilter = ColorMatrixColorFilter(ColorMatrix(edit.colors().toFloats()))
        Canvas(picture).drawPaint(paint)
        stored.bitmap.recycle()
        val output = ByteArrayOutputStream()
        picture.compress(WEBP, 85, output)
        picture.recycle()
        EditedPicture(output.toByteArray(), result.width.toInt(), result.height.toInt())
    } catch (e: OutOfMemoryError) {
        throw GalleryException(NOT_CREATED, e)
    }
}

private val NOT_CREATED = Problem.Failed(503, "The edited picture could not be created. The photo is unchanged. Please retry.")

private val WEBP = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Bitmap.CompressFormat.WEBP_LOSSY
else @Suppress("DEPRECATION") Bitmap.CompressFormat.WEBP

/** More would not fit in the memory of many phones. */
private const val MOST_PIXELS = 24_000_000L

private fun readPicture(file: StoredFile, longestCrop: Double): StoredPicture {
    val details = file.details
    val options = BitmapFactory.Options()
    options.inSampleSize = 1
    while (
        longestCrop / (options.inSampleSize * 2) >= EDITED_SIDE ||
        details.width.toLong() * details.height / (options.inSampleSize * options.inSampleSize) > MOST_PIXELS
    ) options.inSampleSize *= 2
    val bitmap = BitmapFactory.decodeByteArray(file.bytes, 0, file.bytes.size, options) ?: throw GalleryException(NOT_CREATED)
    // Android already turns HEIC photos while decoding them.
    if (details.contentType.startsWith("image/hei")) return StoredPicture(bitmap, 0, false)
    val exif = try {
        ExifInterface(file.bytes.inputStream())
    } catch (_: IOException) {
        return StoredPicture(bitmap, 0, false)
    }
    return StoredPicture(bitmap, exif.rotationDegrees / 90, exif.isFlipped)
}

/** Puts the pixels of the file where the edit wants them. */
private fun PhotoEdit.placeOf(stored: StoredPicture, result: PhotoSize): Matrix {
    val width = stored.bitmap.width.toFloat()
    val height = stored.bitmap.height.toFloat()
    val corners = listOf(PhotoPoint(0.0, 0.0), PhotoPoint(1.0, 0.0), PhotoPoint(0.0, 1.0)).flatMap {
        val place = shownPoint(stored.size, stored.upright(it))
        listOf((place.x * result.width).toFloat(), (place.y * result.height).toFloat())
    }
    return Matrix().apply { setPolyToPoly(floatArrayOf(0f, 0f, width, 0f, 0f, height), 0, corners.toFloatArray(), 0, 3) }
}
