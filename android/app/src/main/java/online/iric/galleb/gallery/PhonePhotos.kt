package online.iric.galleb.gallery

import android.Manifest
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.AssetFileDescriptor
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.exifinterface.media.ExifInterface
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.currentCoroutineContext

/** Where a provider may tell when a photo was taken or last changed, with the milliseconds in one unit of its answer. */
private val DATE_COLUMNS = listOf(
    MediaStore.MediaColumns.DATE_TAKEN to 1L,
    DocumentsContract.Document.COLUMN_LAST_MODIFIED to 1L,
    MediaStore.MediaColumns.DATE_MODIFIED to 1000L,
)

/** The date of the file as an ISO instant, or empty: many providers do not tell it, and some refuse to be asked. */
private fun modified(resolver: ContentResolver, uri: Uri): String = DATE_COLUMNS.firstNotNullOfOrNull { (column, unit) ->
    try {
        resolver.query(uri, arrayOf(column), null, null, null)?.use { cursor ->
            val index = cursor.getColumnIndex(column)
            if (index >= 0 && cursor.moveToFirst() && !cursor.isNull(index)) cursor.getLong(index) else null
        }?.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it * unit).toString() }
    } catch (_: RuntimeException) {
        null
    }
}.orEmpty()

internal fun hasMediaLocation(context: Context) = Build.VERSION.SDK_INT < 29 ||
    context.checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED

private val HEIC = setOf("heic", "heif")
private const val READ_SIZE = 64 * 1024
private const val GPS_DENIED = "Photo location permission is missing. Allow it in Settings or uncheck Request original GPS metadata and select again."
private const val GPS_UNSUPPORTED = "This provider cannot supply original GPS metadata. Choose another source or uncheck Request original GPS metadata and select again."

/** Never transcodes, persists a grant, or writes a copy to disk. */
fun phonePhoto(context: Context, uri: Uri, originalLocation: Boolean): UploadSource =
    PhonePhoto(context.applicationContext, uri, originalLocation)

private class PhonePhoto(
    private val app: Context,
    private val uri: Uri,
    private val originalLocation: Boolean,
) : UploadSource {
    private val resolver = app.contentResolver

    override suspend fun facts(): UploadFacts = withContext(Dispatchers.IO) {
        var name: String? = null
        var size: Long? = null
        var type: String? = null
        try {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameColumn >= 0) name = cursor.getString(nameColumn)
                    val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) size = cursor.getLong(sizeColumn).takeIf { it > 0 }
                }
            }
            type = resolver.getType(uri)
        } catch (_: RuntimeException) {
            // Reading the photo tells what is wrong with it.
        }
        val isHeic = type?.removePrefix("image/") in HEIC || name?.substringAfterLast('.')?.lowercase() in HEIC
        UploadFacts(name ?: "photo", size, isHeic)
    }

    override suspend fun read(facts: UploadFacts): UploadFile? = withContext(Dispatchers.IO) {
        if (originalLocation && !hasMediaLocation(app)) rejectUpload(GPS_DENIED)
        try {
            val original = if (originalLocation && Build.VERSION.SDK_INT >= 29) {
                val media = when (uri.authority) {
                    // Picker access, including location consent, is scoped to the returned URI.
                    // requireOriginal is unsupported for these URIs, even with media-location permission.
                    MediaStore.AUTHORITY -> uri.takeUnless {
                        it.pathSegments.firstOrNull() in setOf("picker", "picker_get_content")
                    }
                    "com.android.externalstorage.documents" -> MediaStore.getMediaUri(app, uri)
                    "com.android.providers.media.documents" -> if (Build.VERSION.SDK_INT >= 31) MediaStore.getMediaUri(app, uri) else null
                    else -> null
                }
                media?.let { MediaStore.setRequireOriginal(it) }
            } else null
            val file = resolver.openAssetFileDescriptor(original ?: uri, "r")
                ?: rejectUpload("The selected photo could not be opened. Select it again.")
            val bytes = file.use { readBytes(it, facts.size) } ?: return@withContext null
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            if (options.outWidth.toLong() * options.outHeight > MAX_PHOTO_PIXELS) {
                rejectUpload("Photos must be at most 50,000,000 pixels.")
            }
            // A MediaStore original may genuinely have no GPS. Other providers cannot guarantee unredacted bytes.
            if (originalLocation && Build.VERSION.SDK_INT >= 29 && original == null) verifyPhotoGps(bytes)
            UploadFile(facts.name, bytes, modified(resolver, uri))
        } catch (e: Exception) {
            val message = when (e) {
                is CancellationException, is GalleryException -> throw e
                is SecurityException -> if (originalLocation && !hasMediaLocation(app)) GPS_DENIED
                    else "Photo access was denied. Select the photo again."
                is UnsupportedOperationException -> when {
                    !originalLocation -> "This provider cannot open the photo. Choose another source."
                    !hasMediaLocation(app) -> GPS_DENIED
                    else -> GPS_UNSUPPORTED
                }
                // Android passes on many other exceptions of the app that provides the photo.
                else -> "The selected photo could not be read. Select it again."
            }
            throw GalleryException(Problem.Failed(400, message), e)
        }
    }
}

/**
 * Reads into one array, so that a photo of a known [size] takes up only that much memory. The array grows only for
 * files of an unknown size.
 */
private suspend fun readBytes(file: AssetFileDescriptor, size: Long?): ByteArray? {
    val expected = size ?: file.length.coerceAtLeast(0)
    if (expected > MAX_PHOTO_BYTES) rejectUpload(TOO_LARGE)
    var bytes = ByteArray(expected.toInt())
    var count = 0
    file.createInputStream().use { input ->
        while (true) {
            currentCoroutineContext().ensureActive()
            if (count == bytes.size) {
                val next = input.read()
                if (next < 0) break
                if (size != null) return null
                if (count == MAX_PHOTO_BYTES) rejectUpload(TOO_LARGE)
                bytes = bytes.copyOf((count * 2).coerceIn(READ_SIZE, MAX_PHOTO_BYTES))
                bytes[count++] = next.toByte()
            }
            val read = input.read(bytes, count, minOf(READ_SIZE, bytes.size - count))
            if (read < 0) break
            count += read
        }
    }
    return if (count == bytes.size) bytes else if (size == null) bytes.copyOf(count) else null
}

private fun verifyPhotoGps(bytes: ByteArray) {
    val coordinates = try {
        ExifInterface(bytes.inputStream()).latLong
    } catch (e: IOException) {
        throw GalleryException(Problem.Failed(400, "Cannot read GPS metadata. Choose another source or uncheck Request original GPS metadata and select again."), e)
    }
    if (coordinates == null || !coordinates.all { it.isFinite() }) {
        rejectUpload("No readable GPS coordinates. The photo may have none or the provider removed them. Choose another source or uncheck Request original GPS metadata and select again.")
    }
}
