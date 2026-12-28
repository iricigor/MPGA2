package online.iric.galleb

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import java.io.FileNotFoundException
import java.io.IOException
import java.io.OutputStream
import online.iric.galleb.gallery.ZipTarget

/**
 * A file that the user created with the file picker of Android. The app that keeps it may answer with any exception.
 *
 * @param askedName stands in for the name when that app does not tell it.
 */
class ZipDocument(private val resolver: ContentResolver, private val address: Uri, private val askedName: String) : ZipTarget {
    override fun name(): String = attempt {
        resolver.query(address, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    } ?: askedName

    override fun open(): OutputStream {
        // Otherwise the permission ends when the user closes the app during the download.
        attempt { resolver.takePersistableUriPermission(address, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        return try {
            resolver.openOutputStream(address, "wt")
        } catch (e: RuntimeException) {
            throw IOException(e)
        } ?: throw FileNotFoundException(address.toString())
    }

    override fun keep() {
        attempt { resolver.releasePersistableUriPermission(address, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
    }

    override fun delete() {
        attempt { DocumentsContract.deleteDocument(resolver, address) }
        keep()
    }

    @IgnorableReturnValue
    private fun <T> attempt(action: () -> T): T? = try {
        action()
    } catch (_: Exception) {
        null
    }
}
