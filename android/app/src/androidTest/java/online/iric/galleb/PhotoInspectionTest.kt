package online.iric.galleb

import android.graphics.Bitmap
import androidx.exifinterface.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.UploadFile
import online.iric.galleb.gallery.inspectPhoto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PhotoInspectionTest {
    @Test
    fun readsPropertiesLikeTheApi() = runBlocking {
        val bytes = withExif(
            ExifInterface.TAG_ORIENTATION to "6",
            ExifInterface.TAG_DATETIME_ORIGINAL to "2026:06:14 09:05:07",
            ExifInterface.TAG_MAKE to "Google",
            ExifInterface.TAG_MODEL to "Pixel 9",
            ExifInterface.TAG_EXPOSURE_TIME to "0.004",
            ExifInterface.TAG_F_NUMBER to "1.7",
            ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY to "50",
            ExifInterface.TAG_FOCAL_LENGTH to "69/10",
            ExifInterface.TAG_GPS_LATITUDE to "43/1,30/1,0/1",
            ExifInterface.TAG_GPS_LATITUDE_REF to "N",
            ExifInterface.TAG_GPS_LONGITUDE to "16/1,15/1,0/1",
            ExifInterface.TAG_GPS_LONGITUDE_REF to "W",
        )
        assertEquals(
            PhotoDetails(
                "photo.jpg", "image/jpeg", bytes.size.toLong(), width = 100, height = 300,
                listOf(
                    "Date taken" to "2026-06-14 09:05",
                    "Camera" to "Google Pixel 9",
                    "Exposure" to "1/250 s",
                    "Aperture" to "f/1.7",
                    "ISO" to "50",
                    "Focal length" to "6.9 mm",
                    "Location" to "43.50000, -16.25000",
                ),
            ),
            inspectPhoto(UploadFile("photo.jpg", bytes)),
        )
    }

    @Test
    fun readsPhotosWithoutProperties() = runBlocking {
        for (format in listOf(Bitmap.CompressFormat.PNG, Bitmap.CompressFormat.JPEG)) {
            val details = inspectPhoto(UploadFile("photo", image(format)))
            assertEquals(300 to 100, details.width to details.height)
            assertEquals(emptyList<Pair<String, String>>(), details.properties)
        }
    }

    @Test
    fun rejectsPhotosThatCannotBeShown() {
        for (bytes in listOf(byteArrayOf(1, 2, 3), image(Bitmap.CompressFormat.PNG).copyOf(40))) {
            assertThrows(GalleryException::class.java) {
                runBlocking { inspectPhoto(UploadFile("photo", bytes)) }
            }
        }
    }

    private fun withExif(vararg values: Pair<String, String>): ByteArray {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val file = File.createTempFile("inspected-photo-", ".jpg", context.cacheDir)
        try {
            file.writeBytes(image(Bitmap.CompressFormat.JPEG))
            ExifInterface(file).apply {
                values.forEach { (tag, value) -> setAttribute(tag, value) }
                saveAttributes()
            }
            return file.readBytes()
        } finally {
            check(file.delete())
        }
    }

    private fun image(format: Bitmap.CompressFormat): ByteArray {
        val bitmap = Bitmap.createBitmap(300, 100, Bitmap.Config.ARGB_8888)
        return ByteArrayOutputStream().also { bitmap.compress(format, 90, it) }.toByteArray().also { bitmap.recycle() }
    }
}
