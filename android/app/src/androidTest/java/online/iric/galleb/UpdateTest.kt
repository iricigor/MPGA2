package online.iric.galleb

import androidx.activity.compose.setContent
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import online.iric.galleb.ui.UpdateSection
import online.iric.galleb.updates.AppUpdates
import online.iric.galleb.updates.UpdateController
import online.iric.galleb.updates.UpdateException
import online.iric.galleb.updates.UpdateProblem
import online.iric.galleb.updates.UpdateRelease
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class UpdateTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun checkingAndCancellingConfirmationNeverDownloads() {
        var checks = 0
        var downloads = 0
        val source = object : AppUpdates {
            override val enabled = true
            override val versionName = "1.0.0"
            override suspend fun check(): UpdateRelease {
                checks++
                return UpdateRelease(
                    12, "1.2.3",
                    "https://github.com/iricigor/MPGA2/releases/download/android-v1.2.3-12/galleb-release.apk",
                    100, "a".repeat(64),
                )
            }
            override suspend fun download(release: UpdateRelease, progress: (Long) -> Unit): File {
                downloads++
                throw UpdateException(UpdateProblem.Storage)
            }
        }
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                val scope = rememberCoroutineScope()
                val controller = remember { UpdateController(scope, source, 2) }
                UpdateSection(controller)
            }
        }
        compose.waitForIdle()
        assertEquals(0, checks)
        compose.onNodeWithText("Check for updates").performClick()
        compose.onNodeWithText("Update to 1.2.3?").assertIsDisplayed()
        assertEquals(0, downloads)
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("Version 1.2.3 is available.").assertIsDisplayed()
        assertEquals(0, downloads)
        compose.onNodeWithText("Update").performClick()
        compose.onAllNodesWithText("Update")[1].performClick()
        compose.onNodeWithText("Could not save or read the update. Check available storage and try again.").assertIsDisplayed()
        assertEquals(1, downloads)
    }

    @Test
    fun installerCanReadOnlyTheUpdateCacheThroughContentUris() {
        val context = compose.activity
        val directory = File(context.cacheDir, "updates").apply { mkdirs() }
        val apk = File(directory, "provider-test.apk").apply { writeText("update bytes") }
        val unrelated = File(context.cacheDir, "not-an-update.txt").apply { writeText("private") }
        try {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", apk)
            assertEquals("content", uri.scheme)
            assertEquals("application/vnd.android.package-archive", context.contentResolver.getType(uri))
            assertEquals("update bytes", context.contentResolver.openInputStream(uri)!!.bufferedReader().use { it.readText() })
            assertThrows(IllegalArgumentException::class.java) {
                FileProvider.getUriForFile(context, "${context.packageName}.updates", unrelated)
            }
        } finally {
            apk.delete()
            unrelated.delete()
        }
    }
}
