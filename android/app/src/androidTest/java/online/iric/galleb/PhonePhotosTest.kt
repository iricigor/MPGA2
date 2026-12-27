package online.iric.galleb

import android.graphics.Bitmap
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.util.zip.CRC32
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.MAX_PHOTO_BYTES
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.phonePhoto
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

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
            val selected = phonePhoto(context.contentResolver, Uri.fromFile(file), originalLocation = false).read()
            selected.validate()
            assertArrayEquals(bytes, selected.bytes)
        }
    }

    @Test
    fun enforcesByteLimitEvenWhenProviderSizeIsUnknown() = runBlocking {
        withPhoto(byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte())) { file ->
            RandomAccessFile(file, "rw").use { it.setLength(MAX_PHOTO_BYTES.toLong() + 1) }
            val problem = failure { phonePhoto(context.contentResolver, Uri.fromFile(file), false).read() }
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
                phonePhoto(context.contentResolver, Uri.fromFile(file), false).read()
            })
        }
        header.putInt(20, 5_000)
        crc.reset()
        crc.update(png, 12, 17)
        header.putInt(29, crc.value.toInt())
        withPhoto(png) { file ->
            assertArrayEquals(png, phonePhoto(context.contentResolver, Uri.fromFile(file), false).read().bytes)
        }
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
