package online.iric.galleb

import android.Manifest
import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.content.pm.ProviderInfo
import android.database.MatrixCursor
import android.database.sqlite.SQLiteException
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.exifinterface.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.util.zip.CRC32
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.MAX_PHOTO_BYTES
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.UploadFacts
import online.iric.galleb.gallery.UploadSource
import online.iric.galleb.gallery.phonePhoto
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

private val PHOTO = Uri.parse("content://galleb.test.photos/photo")

@RunWith(AndroidJUnit4::class)
class PhonePhotosTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun readsSelectedBytesWithoutConversion() = runBlocking {
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val bytes = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray() +
            "embedded metadata remains untouched".toByteArray()
        image.recycle()
        withPhoto(bytes) { file ->
            val selected = phonePhoto(context, Uri.fromFile(file), originalLocation = false).read()
            selected.validate()
            assertArrayEquals(bytes, selected.bytes)
        }
    }

    @Test
    fun gpsRequestRejectsRedactedBytesAndPreservesTaggedOriginals() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        image.recycle()
        if (Build.VERSION.SDK_INT >= 29) {
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
                context.packageName, Manifest.permission.ACCESS_MEDIA_LOCATION,
            )
        }
        withPhoto(jpeg) { file ->
            val source = phonePhoto(context, Uri.fromFile(file), originalLocation = true)
            val problem = failure { source.read() } as Problem.Failed
            assertTrue(problem.message.orEmpty().contains("No readable GPS coordinates"))
            assertTrue(problem.message.orEmpty().contains("uncheck Request original GPS metadata"))
            ExifInterface(file).apply {
                setLatLong(45.0, -90.0)
                saveAttributes()
            }
            assertArrayEquals(file.readBytes(), source.read().bytes)
        }
    }

    @Test
    fun mediaStoreBatchPreservesTwoTaggedOriginalsAndAllowsAPhotoWithoutGps() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
            context.packageName, Manifest.permission.ACCESS_MEDIA_LOCATION,
        )
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        image.recycle()
        val originals = mutableListOf<ByteArray>()
        withPhoto(jpeg) { file ->
            ExifInterface(file).apply { setLatLong(45.0, -90.0); saveAttributes() }
            originals += file.readBytes()
            ExifInterface(file).apply { setLatLong(-30.0, 60.0); saveAttributes() }
            originals += file.readBytes()
        }
        originals += jpeg
        val media = mutableListOf<Uri>()
        try {
            originals.forEachIndexed { index, bytes ->
                val uri = checkNotNull(context.contentResolver.insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                    ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, "galleb-gps-test-$index.jpg")
                        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/GallebTests")
                    },
                ))
                media += uri
                context.contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
            }
            val selected = media.map { phonePhoto(context, it, true).read() }
            originals.zip(selected).forEach { (expected, actual) -> assertArrayEquals(expected, actual.bytes) }
            assertArrayEquals(doubleArrayOf(45.0, -90.0), ExifInterface(selected[0].bytes.inputStream()).latLong!!, 0.0001)
            assertNull(ExifInterface(selected[2].bytes.inputStream()).latLong)
        } finally {
            media.forEach { context.contentResolver.delete(it, null, null) }
        }
    }

    @Test
    fun missingPermissionIsNotReportedAsAnUnsupportedProvider() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val denied = object : ContextWrapper(context) {
            override fun getApplicationContext() = this
            override fun checkSelfPermission(permission: String) = PackageManager.PERMISSION_DENIED
        }
        val problem = failure { phonePhoto(denied, Uri.parse("content://unreadable/photo"), true).read() } as Problem.Failed
        assertTrue(problem.message.orEmpty().contains("permission is missing"))
        assertFalse(problem.message.orEmpty().contains("provider"))
    }

    @Test
    fun pickerUrisPreserveGrantedGpsAndOtherExifWithoutRequireOriginal() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        image.recycle()
        withPhoto(jpeg) { file ->
            ExifInterface(file).apply {
                setLatLong(45.0, -90.0)
                setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, "2026:12:31 12:34:56")
                setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
                saveAttributes()
            }
            for (path in listOf("picker", "picker_get_content")) {
                val uri = Uri.parse("content://media/$path/0/com.android.providers.media.photopicker/media/1")
                val fake = providing(onOpenUri = { opened ->
                    assertEquals(uri, opened)
                    assertFalse(MediaStore.getRequireOriginal(opened))
                }) { open(file) }
                val selected = phonePhoto(fake, uri, true).read()
                assertArrayEquals(file.readBytes(), selected.bytes)
                val exif = ExifInterface(selected.bytes.inputStream())
                assertArrayEquals(doubleArrayOf(45.0, -90.0), exif.latLong!!, 0.0001)
                assertEquals("2026:12:31 12:34:56", exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL))
                assertEquals(ExifInterface.ORIENTATION_ROTATE_90, exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, 0))
                file.writeBytes(jpeg)
                val problem = failure { phonePhoto(fake, uri, true).read() } as Problem.Failed
                assertTrue(problem.message.orEmpty().contains("No readable GPS"))
                assertArrayEquals(jpeg, phonePhoto(fake, uri, false).read().bytes)
                ExifInterface(file).apply {
                    setLatLong(45.0, -90.0)
                    setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, "2026:12:31 12:34:56")
                    setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
                    saveAttributes()
                }
            }
        }
    }

    @Test
    fun unsupportedOriginalIsExplicitAndCanBeReadOnlyAfterChoosingWithoutGps() = runBlocking {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val jpeg = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        image.recycle()
        withPhoto(jpeg) { file ->
            var refuses = true
            var opens = 0
            val fake = providing(size = file.length()) {
                opens++
                if (refuses) throw UnsupportedOperationException("No originals")
                open(file)
            }
            val problem = failure { phonePhoto(fake, PHOTO, true).read() } as Problem.Failed
            assertTrue(problem.message.orEmpty().contains("provider cannot supply"))
            assertEquals(1, opens)
            refuses = false
            assertArrayEquals(jpeg, phonePhoto(fake, PHOTO, false).read().bytes)
            assertEquals(2, opens)
            val absent = failure { phonePhoto(fake, PHOTO, true).read() } as Problem.Failed
            assertTrue(absent.message.orEmpty().contains("No readable GPS"))
        }
    }

    @Test
    fun knowsNameSizeAndTypeWithoutReadingThePhoto() = runBlocking {
        suspend fun facts(name: String?, size: Long?, type: String?) =
            phonePhoto(providing(name, size, type) { error("Not to be read yet") }, PHOTO, false).facts()
        assertEquals(UploadFacts("summer.jpg", 1_000, isHeic = false), facts("summer.jpg", 1_000, "image/jpeg"))
        assertEquals(UploadFacts("summer.jpg", null, isHeic = false), facts("summer.jpg", null, "image/jpeg"))
        assertEquals("a provider that doesn't know it", UploadFacts("summer.jpg", null, isHeic = false), facts("summer.jpg", 0, "image/jpeg"))
        assertEquals(UploadFacts("photo", 1_000, isHeic = true), facts(null, 1_000, "image/heic"))
        assertEquals(UploadFacts("summer.HEIC", 1_000, isHeic = true), facts("summer.HEIC", 1_000, null))
    }

    @Test
    fun readsTheWholePhotoWhateverItsProviderTellsAboutTheSize() = runBlocking {
        val bytes = ByteArray(300_000) { (it % 251).toByte() }
        withPhoto(bytes) { file ->
            val right = file.length()
            for (told in listOf(right, null, right - 1, right + 1)) for (isStream in listOf(false, true)) {
                val case = "told $told, stream $isStream"
                val source = phonePhoto(
                    providing(size = told) { if (isStream) stream { it.write(bytes) } else open(file) }, PHOTO, false,
                )
                val facts = source.facts()
                val first = source.read(facts)
                assertEquals(case, told == null || told == right, first != null)
                assertArrayEquals(case, bytes, (first ?: source.read(facts.copy(size = null)))?.bytes)
            }
        }
    }

    @Test
    fun enforcesByteLimitOfAStreamWithoutASize() = runBlocking {
        val block = ByteArray(1_000_000)
        val source = phonePhoto(providing { stream { output -> repeat(26) { output.write(block) } } }, PHOTO, false)
        assertEquals(Problem.Failed(400, "Photos must be at most 25 MB."), failure { source.read() })
    }

    @Test
    fun anyErrorOfTheProviderOnlyFailsItsPhoto() = runBlocking {
        val errors = listOf(
            IllegalStateException("Closed"), IllegalArgumentException("Unknown photo"), SQLiteException("Locked"),
            NullPointerException(), FileNotFoundException("Deleted"),
        )
        for (error in errors) {
            val source = phonePhoto(providing(onQuery = { if (error is RuntimeException) throw error }) { throw error }, PHOTO, false)
            assertEquals(Problem.Failed(400, "The selected photo could not be read. Select it again."), failure { source.read() })
        }
    }

    @Test
    fun enforcesByteLimitEvenWhenProviderSizeIsUnknown() = runBlocking {
        withPhoto(byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte())) { file ->
            RandomAccessFile(file, "rw").use { it.setLength(MAX_PHOTO_BYTES.toLong() + 1) }
            val problem = failure { phonePhoto(context, Uri.fromFile(file), false).read() }
            assertEquals(Problem.Failed(400, "Photos must be at most 25 MB."), problem)
        }
    }

    @Test
    fun checksDecodedBoundsWithoutAllocatingPixels() = runBlocking {
        val image = Bitmap.createBitmap(2, 1, Bitmap.Config.ARGB_8888)
        val png = ByteArrayOutputStream().also { image.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        image.recycle()
        val header = ByteBuffer.wrap(png)
        header.putInt(16, 10_000)
        header.putInt(20, 5_001)
        val crc = CRC32().apply { update(png, 12, 17) }
        header.putInt(29, crc.value.toInt())
        withPhoto(png) { file ->
            assertEquals(Problem.Failed(400, "Photos must be at most 50,000,000 pixels."), failure {
                phonePhoto(context, Uri.fromFile(file), false).read()
            })
        }
        header.putInt(20, 5_000)
        crc.reset()
        crc.update(png, 12, 17)
        header.putInt(29, crc.value.toInt())
        withPhoto(png) { file ->
            assertArrayEquals(png, phonePhoto(context, Uri.fromFile(file), false).read().bytes)
        }
    }

    private suspend fun UploadSource.read() = checkNotNull(read(facts()))

    /** The app with a provider of [PHOTO], for example a cloud service. */
    private fun providing(
        name: String? = "photo.jpg",
        size: Long? = null,
        type: String? = "image/jpeg",
        onQuery: () -> Unit = {},
        onOpenUri: (Uri) -> Unit = {},
        onOpen: () -> ParcelFileDescriptor,
    ): Context {
        assumeTrue(Build.VERSION.SDK_INT >= 29)
        val provider = object : ContentProvider() {
            override fun onCreate() = true
            override fun getType(uri: Uri) = type
            override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, order: String?): MatrixCursor {
                onQuery()
                return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply { addRow(arrayOf<Any?>(name, size)) }
            }
            override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
                onOpenUri(uri)
                return onOpen()
            }
            override fun insert(uri: Uri, values: ContentValues?): Uri? = error("Not used")
            override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = error("Not used")
            override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = error("Not used")
        }
        provider.attachInfo(context, ProviderInfo().apply { authority = PHOTO.authority })
        return object : ContextWrapper(context) {
            override fun getApplicationContext() = this
            override fun getContentResolver() = ContentResolver.wrap(provider)
            override fun checkSelfPermission(permission: String) = PackageManager.PERMISSION_GRANTED
        }
    }

    private fun open(file: File) = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)

    /** Nobody knows the size of what is sent this way before its end. */
    private fun stream(write: (OutputStream) -> Unit): ParcelFileDescriptor {
        val (reading, writing) = ParcelFileDescriptor.createPipe()
        thread {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(writing).use(write)
            } catch (_: IOException) {
                // The app has read enough.
            }
        }
        return reading
    }

    private suspend fun withPhoto(bytes: ByteArray, test: suspend (File) -> Unit) {
        val file = File.createTempFile("selected-photo-", ".image", context.cacheDir)
        try {
            file.writeBytes(bytes)
            test(file)
        } finally {
            check(file.delete())
        }
    }

    private suspend fun failure(read: suspend () -> Unit): Problem {
        try {
            read()
            fail("Expected a gallery error")
        } catch (e: GalleryException) {
            return e.problem
        }
        error("Unreachable")
    }
}
