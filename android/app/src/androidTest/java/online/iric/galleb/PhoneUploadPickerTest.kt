package online.iric.galleb

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.performClick
import androidx.core.app.ActivityOptionsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import online.iric.galleb.ui.PhoneUploadPicker
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class PhoneUploadPickerTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val registry = Results()
    private val selections = mutableListOf<Pair<List<Uri>, Boolean>>()

    @Test
    fun missingPermissionIsRequestedOnceThenBothSelectedOriginalsContinueTogether() {
        show(permissionGranted = false)
        requestGps()
        assertEquals(listOf(Manifest.permission.ACCESS_MEDIA_LOCATION), registry.inputs)
        assertTrue(selections.isEmpty())
        compose.runOnIdle { registry.dispatchResult(registry.code, true) }
        assertTrue(registry.contracts.last() is ActivityResultContracts.PickMultipleVisualMedia)
        val intent = registry.intents.last()
        assertTrue(intent.getBooleanExtra(MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS, false))
        assertEquals("image/*", intent.type)
        if (ActivityResultContracts.PickVisualMedia.isPhotoPickerAvailable(compose.activity)) {
            assertNotEquals(Intent.ACTION_OPEN_DOCUMENT, intent.action)
        }
        val uris = listOf(Uri.parse("content://photos/first"), Uri.parse("content://photos/second"))
        deliver(uris)
        assertEquals(listOf(uris to true), selections)
        assertEquals(1, registry.contracts.count { it is ActivityResultContracts.RequestPermission })
    }

    @Test
    fun denialDoesNotLaunchOrUploadUntilUserExplicitlyChoosesWithoutGps() {
        show(permissionGranted = false)
        requestGps()
        compose.runOnIdle { registry.dispatchResult(registry.code, false) }
        compose.onNodeWithText("Photo location permission was denied.", substring = true).assertIsDisplayed()
        assertEquals(1, registry.contracts.size)
        assertTrue(selections.isEmpty())
        compose.onNodeWithText("Choose without GPS").performClick()
        assertTrue(registry.contracts.last() is ActivityResultContracts.PickMultipleVisualMedia)
        assertFalse(registry.intents.last().getBooleanExtra(MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS, false))
        val uris = listOf(Uri.parse("content://photos/first"), Uri.parse("content://photos/second"))
        deliver(uris)
        assertEquals(listOf(uris to false), selections)
    }

    @Test
    fun existingPermissionAndCancelledSelectionDoNotRequestAgainOrUpload() {
        show(permissionGranted = true)
        requestGps()
        assertEquals(1, registry.contracts.size)
        assertTrue(registry.contracts.single() is ActivityResultContracts.PickMultipleVisualMedia)
        assertTrue(registry.intents.single().getBooleanExtra(MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS, false))
        compose.runOnIdle { registry.dispatchResult(registry.code, Activity.RESULT_CANCELED, null) }
        assertTrue(selections.all { it.first.isEmpty() })
    }

    @Test
    fun withoutGpsStillUsesThePhotoPickerAndDoesNotRequestLocation() {
        show(permissionGranted = false)
        compose.onNodeWithText("Add photos").performClick()
        compose.onNodeWithText("Choose photos").performClick()
        assertTrue(registry.contracts.single() is ActivityResultContracts.PickMultipleVisualMedia)
        assertFalse(registry.intents.single().getBooleanExtra(MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS, false))
        val uris = listOf(Uri.parse("content://photos/first"), Uri.parse("content://photos/second"))
        deliver(uris)
        assertEquals(listOf(uris to false), selections)
    }

    private fun show(permissionGranted: Boolean) {
        compose.activityRule.scenario.onActivity { activity ->
            val context = object : ContextWrapper(activity) {
                override fun checkSelfPermission(permission: String) =
                    if (permission == Manifest.permission.ACCESS_MEDIA_LOCATION) {
                        if (permissionGranted) PackageManager.PERMISSION_GRANTED else PackageManager.PERMISSION_DENIED
                    } else super.checkSelfPermission(permission)
            }
            val owner = object : ActivityResultRegistryOwner {
                override val activityResultRegistry = registry
            }
            activity.setContent {
                CompositionLocalProvider(
                    LocalContext provides context,
                    LocalActivityResultRegistryOwner provides owner,
                ) {
                    PhoneUploadPicker(isDemo = true) { uris, gps -> selections += uris to gps }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun requestGps() {
        compose.onNodeWithText("Add photos").performClick()
        compose.onNode(isToggleable()).performClick()
        compose.onNodeWithText("Choose photos").performClick()
    }

    private fun deliver(uris: List<Uri>) {
        val clip = ClipData.newRawUri("photos", uris.first())
        uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
        compose.runOnIdle {
            registry.dispatchResult(registry.code, Activity.RESULT_OK, Intent().apply { clipData = clip })
        }
        compose.waitForIdle()
    }

    private class Results : ActivityResultRegistry() {
        var code = 0
        val contracts = mutableListOf<ActivityResultContract<*, *>>()
        val inputs = mutableListOf<Any?>()
        val intents = mutableListOf<Intent>()
        override fun <I, O> onLaunch(
            requestCode: Int,
            contract: ActivityResultContract<I, O>,
            input: I,
            options: ActivityOptionsCompat?,
        ) {
            code = requestCode
            contracts += contract
            inputs += input
            intents += contract.createIntent(androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext, input)
        }
    }
}
