package online.iric.galleb.recognition

import ai.onnxruntime.OrtException
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.system.Os
import androidx.exifinterface.media.ExifInterface
import java.io.IOException
import kotlin.math.max
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The longest side of a preview. Larger pictures only occur in the demo, which has no previews. */
private const val LONGEST_SIDE = 2048

/** Finds and reads faces on this device. No picture leaves it. */
class DeviceFaces(private val files: RecognitionFiles) : FaceReading {
    init {
        // ONNX Runtime reads this when it loads. Otherwise it may report the device and its use to Microsoft.
        Os.setenv("ORT_DISABLE_TELEMETRY", "1", true)
    }

    override suspend fun isPossible() = withContext(Dispatchers.Default) { hasRuntime() }

    override suspend fun missingBytes() = files.missingBytes()

    override suspend fun open(onProgress: (Long) -> Unit): FaceReader {
        val (detector, recognizer) = files.load(onProgress)
        val model = withContext(Dispatchers.Default) { FaceModel(detector, recognizer) }
        return object : FaceReader {
            override suspend fun read(picture: ByteArray) = withContext(Dispatchers.Default) {
                try {
                    pixelsOf(picture)?.let(model::read)
                } catch (e: OrtException) {
                    throw ScanException(ScanProblem.NotStarted, e)
                }
            }

            override fun close() = model.close()
        }
    }
}

/** Returns the picture as people see it, or null when it cannot be decoded. */
internal fun pixelsOf(picture: ByteArray): Pixels? = try {
    decode(picture)?.let { bitmap ->
        val colors = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(colors, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        val pixels = Pixels(bitmap.width, bitmap.height, colors)
        bitmap.recycle()
        shrink(pixels, LONGEST_SIDE)
    }
} catch (_: OutOfMemoryError) {
    null
}

private fun decode(picture: ByteArray): Bitmap? {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(picture, 0, picture.size, options)
    val longest = max(options.outWidth, options.outHeight)
    if (longest <= 0) return null
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    while (longest / (options.inSampleSize * 2) >= LONGEST_SIDE) options.inSampleSize *= 2
    val stored = BitmapFactory.decodeByteArray(picture, 0, picture.size, options) ?: return null

    // Previews are upright and have no such note. Android already turns HEIC photos while decoding them.
    if (options.outMimeType.orEmpty().startsWith("image/hei")) return stored
    val turn = Matrix()
    try {
        val exif = ExifInterface(picture.inputStream())
        if (exif.isFlipped) turn.postScale(-1f, 1f)
        turn.postRotate(exif.rotationDegrees.toFloat())
    } catch (_: IOException) {
        return stored
    }
    if (turn.isIdentity) return stored
    return Bitmap.createBitmap(stored, 0, 0, stored.width, stored.height, turn, false).also { stored.recycle() }
}
