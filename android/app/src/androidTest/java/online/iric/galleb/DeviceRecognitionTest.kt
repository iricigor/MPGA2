package online.iric.galleb

import android.content.pm.PackageManager
import android.system.Os
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlin.time.measureTimedValue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import online.iric.galleb.recognition.DeviceFaces
import online.iric.galleb.recognition.FaceData
import online.iric.galleb.recognition.FaceModels
import online.iric.galleb.recognition.RecognitionFiles
import online.iric.galleb.recognition.ScannedFace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Real recognition on a device, whose decoders and processor differ from those of a computer. Needs a network: the first
 * test downloads the recognition files from the Galleb website, about 39 MB, as the app does.
 */
@RunWith(AndroidJUnit4::class)
class DeviceRecognitionTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext
    private val faces = DeviceFaces(RecognitionFiles(app.cacheDir.resolve("recognition")))

    /** The website passes the same test with the same files, in tests/recognition.test.ts. */
    @Test
    fun findsTheSameFacesAndNearlyTheSameDataAsTheWebsite() {
        val files = instrumentation.context.assets
        val expected = Json.parseToJsonElement(files.open("expected.json").reader().use { it.readText() }).jsonObject
        assertEquals(FaceModels.VERSION, expected.text("version"))
        val pictures = expected.items("pictures")
        val found = scan(pictures.map { picture -> files.open(picture.text("file")).use { it.readBytes() } })
        for ((picture, scanned) in pictures.zip(found)) {
            val name = picture.text("file")
            val known = picture.items("faces")
            assertEquals(name, known.size, scanned.size)
            for ((face, other) in scanned.zip(known)) {
                val area = other.getValue("area").jsonObject
                assertEquals(area.number("x"), face.area.x, 0.001)
                assertEquals(area.number("y"), face.area.y, 0.001)
                assertEquals(area.number("width"), face.area.width, 0.001)
                assertEquals(area.number("height"), face.area.height, 0.001)
                val similarity = face.data.similarity(FaceData.decode(other.text("data")))
                Log.i(TAG, "$name: similarity to the website's face data $similarity")
                assertTrue("$name $similarity", similarity > 0.999)
            }
        }
    }

    @Test
    fun findsTheFacesOfTheDemo() {
        val names = listOf(
            "victoria-and-rex", "phil-and-jay", "rex-and-jay", "ellie", "all-five", "all-five-again", "looking-up", "ellie-at-the-back",
        )
        val found = scan(names.map { name -> app.assets.open("sprite-fright/$name.webp").use { it.readBytes() } })
        assertEquals(listOf(2, 1, 1, 1, 5, 3, 2, 3), found.map { it.size })
    }

    /** ONNX Runtime reports to Microsoft unless both are in place. A new version could change how it starts. */
    @Test
    fun theRuntimeReportsNothing() {
        val providers = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PROVIDERS).providers.orEmpty()
        assertEquals(emptyList<String>(), providers.map { it.name }.filter { it.startsWith("ai.onnxruntime") })
        assertEquals("1", Os.getenv("ORT_DISABLE_TELEMETRY"))
    }

    private fun scan(pictures: List<ByteArray>): List<List<ScannedFace>> = runBlocking {
        assumeTrue("ONNX Runtime is not part of this build for this processor", faces.isPossible())
        faces.open {}.use { reader ->
            pictures.map { picture ->
                val (found, duration) = measureTimedValue { reader.read(picture) }
                assertNotNull("This device cannot decode the picture", found)
                Log.i(TAG, "${found!!.size} faces in $duration")
                found
            }
        }
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun JsonObject.number(name: String) = getValue(name).jsonPrimitive.double
    private fun JsonObject.items(name: String) = getValue(name).jsonArray.map { it.jsonObject }

    private companion object {
        const val TAG = "Recognition"
    }
}
