package online.iric.galleb.gallery

import android.Manifest
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.Instant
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

private const val GPS_DENIED = "Photo location permission is missing. Allow it in Settings or uncheck Request original GPS metadata and select again."
private const val GPS_UNSUPPORTED = "This provider cannot supply original GPS metadata. Choose another source or uncheck Request original GPS metadata and select again."

/** Never transcodes, persists a grant, or writes a copy to disk. Reads one bounded original at a time. */
fun phonePhoto(context: Context, uri: Uri, originalLocation: Boolean): UploadSource {
    val app = context.applicationContext
    val resolver = app.contentResolver
    return UploadSource(uri.lastPathSegment.orEmpty()) {
        withContext(Dispatchers.IO) {
            if (originalLocation && !hasMediaLocation(app)) rejectUpload(GPS_DENIED)
            try {
                val original = if (originalLocation && Build.VERSION.SDK_INT >= 29) {
                    val media = when (uri.authority) {
                        MediaStore.AUTHORITY -> uri
                        "com.android.externalstorage.documents" -> MediaStore.getMediaUri(app, uri)
                        "com.android.providers.media.documents" -> if (Build.VERSION.SDK_INT >= 31) MediaStore.getMediaUri(app, uri) else null
                        else -> null
                    }
                    media?.let { MediaStore.setRequireOriginal(it) }
                } else null
                val source = original ?: uri
                var name = "photo"
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (nameColumn >= 0 && !cursor.isNull(nameColumn)) name = cursor.getString(nameColumn)
                        val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (sizeColumn >= 0 && !cursor.isNull(sizeColumn) && cursor.getLong(sizeColumn) > MAX_PHOTO_BYTES) {
                            rejectUpload("Photos must be at most 25 MB.")
                        }
                    }
                }
                val bytes = resolver.openInputStream(source)?.use { input ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        if (output.size() + count > MAX_PHOTO_BYTES) rejectUpload("Photos must be at most 25 MB.")
                        output.write(buffer, 0, count)
                    }
                    output.toByteArray()
                } ?: rejectUpload("The selected photo could not be opened. Select it again.")
                val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                if (options.outWidth.toLong() * options.outHeight > MAX_PHOTO_PIXELS) {
                    rejectUpload("Photos must be at most 50,000,000 pixels.")
                }
                // A MediaStore original may genuinely have no GPS. Other providers cannot guarantee unredacted bytes.
                if (originalLocation && Build.VERSION.SDK_INT >= 29 && original == null) verifyPhotoGps(bytes)
                UploadFile(name, bytes, modified(resolver, uri))
            } catch (e: SecurityException) {
                val message = if (originalLocation && !hasMediaLocation(app)) GPS_DENIED
                    else "Photo access was denied. Select the photo again."
                throw GalleryException(Problem.Failed(400, message), e)
            } catch (e: UnsupportedOperationException) {
                val message = when {
                    !originalLocation -> "This provider cannot open the photo. Choose another source."
                    !hasMediaLocation(app) -> GPS_DENIED
                    else -> GPS_UNSUPPORTED
                }
                throw GalleryException(Problem.Failed(400, message), e)
            } catch (e: IOException) {
                throw GalleryException(Problem.Failed(400, "The selected photo could not be read. Select it again."), e)
            }
        }
    }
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
