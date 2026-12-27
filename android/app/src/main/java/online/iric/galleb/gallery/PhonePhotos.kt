package online.iric.galleb.gallery

import android.content.ContentResolver
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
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

/** Never transcodes, persists a grant, or writes a copy to disk. Reads one bounded original at a time. */
fun phonePhoto(resolver: ContentResolver, uri: Uri, originalLocation: Boolean): UploadSource =
    UploadSource(uri.lastPathSegment.orEmpty()) {
        withContext(Dispatchers.IO) {
            try {
                val source = if (originalLocation && Build.VERSION.SDK_INT >= 29) MediaStore.setRequireOriginal(uri) else uri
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
                UploadFile(name, bytes, modified(resolver, uri))
            } catch (e: SecurityException) {
                throw GalleryException(Problem.Failed(400, "Photo access or original GPS permission was denied. Select the photo again."), e)
            } catch (e: UnsupportedOperationException) {
                throw GalleryException(Problem.Failed(400, "This provider cannot supply original GPS metadata. Select again without requesting GPS."), e)
            } catch (e: IOException) {
                throw GalleryException(Problem.Failed(400, "The selected photo could not be read. Select it again."), e)
            }
        }
    }
