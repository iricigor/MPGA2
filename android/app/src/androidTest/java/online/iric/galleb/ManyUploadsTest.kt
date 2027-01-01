package online.iric.galleb

import android.app.Instrumentation
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.WindowManager
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToIndex
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlin.concurrent.thread
import okhttp3.HttpUrl.Companion.toHttpUrl
import online.iric.galleb.gallery.UploadMemory
import online.iric.galleb.ui.ViewSettings
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Adds many photos at once. As in real life, the app reads them from another app and sends them through its own queue. They
 * are few and small, unless `scripts/load-test/phone.mjs` starts this test: it brings large ones to the phone, and a server on
 * the computer takes them. See "Load test of the Android app" in README.md.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class ManyUploadsTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as TestApplication

    /** Where the script has put the photos and the certificate of its server. */
    private val folder = InstrumentationRegistry.getArguments().getString("uploadFolder")?.let(::File)
    private val samples = folder?.listFiles().orEmpty().filter { it.extension in setOf("jpg", "heic") }.sorted()
    private val count = InstrumentationRegistry.getArguments().getString("uploadCount")?.toInt() ?: 120

    /** The first new photo is number 6, because the album has five. */
    private val numbers = 6 until 6 + count
    private val uploads = FakeUploads(server = if (folder == null) null else "https://localhost:8443".toHttpUrl())
    private val gallery = FakeGallery(uploads = uploads)
    private val photoApp = app.contentResolver.acquireUnstableContentProviderClient(TEST_PHOTOS)!!

    init {
        app.getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit().clear().commit()
        app.connect(FakeSignIn(), gallery, certificate = folder?.resolve("server.pem"))
    }

    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @After
    fun close() = photoApp.close()

    @Test
    fun uploadsManyPhotosAtOnce() {
        compose.activityRule.scenario.onActivity { it.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        waitUntil(hasText("Summer in Split"))
        compose.onNodeWithText("Summer in Split").performClick()
        waitUntil(hasContentDescription("IMG_1.jpg"))
        val openedBefore = countOpened()
        val start = SystemClock.elapsedRealtime()
        MemoryWatch().use { memory ->
            val selections = numbers.map(::photo).chunked(100)
            // For now no upload ends. So it is known how many photos were read before, and no question covers the list of files.
            uploads.delay = Long.MAX_VALUE
            compose.addPhotos(selections.first())
            compose.waitUntil(TIMEOUT) { uploads.most > 0 }
            val openedAtFirst = countOpened() - openedBefore
            selections.drop(1).forEach(compose::addPhotos)
            compose.onNodeWithText("Show files").performScrollTo().performClick()
            compose.onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog())).performScrollToIndex(count - 1)
            compose.onNodeWithText("Close").performClick()
            uploads.delay = 100

            // Asking less often than usual, so that the test takes little of the app's memory.
            compose.waitUntil(if (folder == null) 60_000 else 5_400_000) {
                Thread.sleep(500)
                compose.onAllNodesWithText("Skip duplicates").fetchSemanticsNodes().isNotEmpty()
            }
            val seconds = (SystemClock.elapsedRealtime() - start) / 1000
            compose.onNodeWithText("Skip duplicates").performClick()
            val new = numbers.filterNot(::isDuplicate)
            waitUntil(hasText("${new.size} photos uploaded"))
            val opened = countOpened() - openedBefore
            val loads = gallery.requests.count { it.method == "GET" && it.url.encodedPath == "/api/albums/split/photo-list" }
            val limit = UploadMemory().mostUploads
            report(
                """
                Android ${Build.VERSION.RELEASE}, ${mebibytes(Runtime.getRuntime().maxMemory())} for the app, at most ${mebibytes(memory.most)} used
                $count photos in ${selections.size} selections took $seconds s, $opened times a photo was opened, $openedAtFirst before the first upload
                At most ${uploads.most} of $limit uploads at once, ${uploads.mostHeic} with HEIC. The album was loaded $loads times.
                """.trimIndent(),
            )
            assertEquals(new.toSet(), uploads.stored)
            assertTrue("$openedAtFirst photos were read before the first upload", openedAtFirst < count / 4)
            assertTrue("${uploads.most} uploads at once", uploads.most in 2..limit)
            assertEquals(1, uploads.mostHeic)
            assertTrue("The album was loaded $loads times", loads in 2..1 + selections.size)
            // With little memory, a photo may have to be read again.
            if (folder == null) assertEquals(count, opened)
        }
    }

    private fun isDuplicate(number: Int) = number % 20 == 0

    private fun photo(number: Int) = (if (isDuplicate(number)) number - 10 else number).let { copy ->
        val sample = if (samples.isEmpty()) null else samples[copy % samples.size]
        val ending = sample?.extension ?: if (copy % 7 == 0) "heic" else "jpg"
        testPhoto("IMG_$number.$ending", copy, 100_000 + copy * 9_973 % 900_000, isSizeTold = number % 9 != 0, sample)
    }

    private fun countOpened() = photoApp.call("opened", null, null)!!.getInt("opened")

    private fun waitUntil(matcher: SemanticsMatcher) = compose.waitUntilAtLeastOneExists(matcher, TIMEOUT)

    private fun mebibytes(bytes: Long) = "${bytes / (1 shl 20)} MiB"

    /** Shows it where the test was started. */
    private fun report(text: String) =
        instrumentation.sendStatus(0, Bundle().apply { putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$text\n") })

    private companion object {
        const val TIMEOUT = 10_000L
    }
}

/** Looks many times a second how much memory the app uses, including what it no longer needs but Android has not freed yet. */
private class MemoryWatch : AutoCloseable {
    @Volatile
    var most = 0L
        private set

    private val watcher = thread {
        try {
            while (true) {
                most = maxOf(most, Runtime.getRuntime().run { totalMemory() - freeMemory() })
                Thread.sleep(20)
            }
        } catch (_: InterruptedException) {
            // The test is over.
        }
    }

    override fun close() {
        watcher.interrupt()
        watcher.join()
    }
}
