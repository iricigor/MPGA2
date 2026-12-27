package online.iric.galleb.gallery

import android.graphics.BitmapFactory
import androidx.exifinterface.media.ExifInterface
import java.io.IOException
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Reads what the gallery API tells about a photo, on the phone. Rejects a photo that this phone cannot show. */
suspend fun inspectPhoto(file: UploadFile): PhotoDetails = withContext(Dispatchers.Default) {
    val bytes = file.bytes
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    val width = options.outWidth
    val height = options.outHeight
    val contentType = options.outMimeType
    // A damaged photo may still have a readable size, so this decodes a small version of it.
    options.inJustDecodeBounds = false
    options.inSampleSize = Integer.highestOneBit(maxOf(width, height) / 64).coerceAtLeast(1)
    val sample = if (width > 0 && height > 0) BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) else null
    if (sample == null || contentType == null) rejectUpload("Not added because this phone cannot show it as an image.")
    sample.recycle()

    val exif = try {
        ExifInterface(bytes.inputStream())
    } catch (_: IOException) {
        null
    }
    // Android already turns HEIC photos while decoding them.
    val isTurned = !contentType.startsWith("image/hei") && exif != null && exif.rotationDegrees % 180 != 0
    PhotoDetails(
        file.name, contentType, bytes.size.toLong(),
        width = if (isTurned) height else width,
        height = if (isTurned) width else height,
        properties = exif?.let(::describe).orEmpty(),
    )
}

/** The same labels, order and formats as in api/metadata.mjs. */
private fun describe(exif: ExifInterface): List<Pair<String, String>> {
    fun text(tag: String) = exif.getAttribute(tag).orEmpty().trim(' ', '\u0000')
    fun number(tag: String) = exif.getAttributeDouble(tag, 0.0).takeIf { it.isFinite() && it > 0 }
    val date = Regex("""^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2})""")
        .find(text(ExifInterface.TAG_DATETIME_ORIGINAL))?.groupValues
    val make = text(ExifInterface.TAG_MAKE)
    val model = text(ExifInterface.TAG_MODEL)
    val position = exif.latLong?.takeIf { values -> values.all { it.isFinite() } }
    val altitude = exif.getAltitude(Double.NaN)
    return listOf(
        "Date taken" to date?.takeIf { it[1] != "0000" }?.let { "${it[1]}-${it[2]}-${it[3]} ${it[4]}" },
        "Camera" to if (model.startsWith(make, ignoreCase = true)) model else "$make $model".trim(),
        "Lens" to text(ExifInterface.TAG_LENS_MODEL),
        "Exposure" to number(ExifInterface.TAG_EXPOSURE_TIME)?.let {
            if (it < 1) "1/${(1 / it).roundToInt()} s" else "${decimal(it)} s"
        },
        "Aperture" to number(ExifInterface.TAG_F_NUMBER)?.let { "f/${decimal(it)}" },
        "ISO" to text(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY).takeIf { it != "0" },
        "Focal length" to number(ExifInterface.TAG_FOCAL_LENGTH)?.let { "${decimal(it)} mm" },
        "Location" to position?.let { String.format(Locale.ROOT, "%.5f, %.5f", it[0], it[1]) },
        "Altitude" to altitude.takeIf { it.isFinite() }?.let { "${it.roundToInt()} m" },
    ).mapNotNull { (label, value) -> if (value.isNullOrEmpty()) null else label to value }
}

private fun decimal(value: Double): String =
    String.format(Locale.ROOT, "%.2f", value).trimEnd('0').trimEnd('.')
