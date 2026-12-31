package online.iric.galleb

import android.app.Activity
import android.app.Instrumentation
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File

const val TEST_PHOTOS = "online.iric.galleb.test.photos"

/**
 * The address of a photo that [TestPhotos] makes.
 *
 * @param copy is the same for identical photos.
 * @param isSizeTold is false for a photo whose size is only known after reading it.
 * @param sample is the file to copy, instead of making a photo of this [size].
 */
fun testPhoto(name: String, copy: Int, size: Int = 100_000, isSizeTold: Boolean = true, sample: File? = null): Uri =
    Uri.Builder().scheme("content").authority(TEST_PHOTOS).appendPath(name)
        .appendQueryParameter("copy", "$copy")
        .appendQueryParameter("size", "$size")
        .appendQueryParameter("told", "$isSizeTold")
        .apply { if (sample != null) appendQueryParameter("sample", sample.path) }
        .build()

/** Adds photos to the open album. The phone's photo picker belongs to another app, so it is not opened and only answers. */
fun ComposeTestRule.addPhotos(photos: List<Uri>) {
    val choice = ClipData.newRawUri("", photos.first())
    photos.drop(1).forEach { choice.addItem(ClipData.Item(it)) }
    val picker = object : Instrumentation.ActivityMonitor() {
        override fun onStartActivity(intent: Intent) =
            Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().apply { clipData = choice })
    }
    onNodeWithText("Add photos").performScrollTo().performClick()
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    instrumentation.addMonitor(picker)
    try {
        onNodeWithText("Choose photos").performClick()
        waitForIdle()
    } finally {
        instrumentation.removeMonitor(picker)
    }
}
