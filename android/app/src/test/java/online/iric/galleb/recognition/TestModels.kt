package online.iric.galleb.recognition

import java.io.File
import java.net.URI
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

private const val MODEL_ZOO =
    "https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models"
private val sources = mapOf(
    FaceModels.DETECTOR to "face_detection_yunet/face_detection_yunet_2026may.onnx",
    FaceModels.RECOGNIZER to "face_recognition_sface/face_recognition_sface_2021dec.onnx",
)

/** Test data that the website uses too. */
internal fun sharedFile(name: String) = File("../../recognition/tests", name)
internal fun sharedJson(name: String): JsonObject = Json.parseToJsonElement(sharedFile(name).readText()).jsonObject

/**
 * The real models on this computer. They come from the build of the website if there is one, or else from the authors:
 * a release is tested while the website with a new version of them is still being published.
 */
internal fun testModels(): FaceModel = runBlocking {
    val folder = File(System.getProperty("java.io.tmpdir"), "galleb-recognition").apply { mkdirs() }
    for ((model, path) in sources) {
        val file = folder.resolve(model.name)
        if (file.length() == model.bytes.toLong()) continue
        val built = File("../../public/recognition", model.name)
        runCatching {
            val source = if (built.isFile) built.inputStream() else URI("$MODEL_ZOO/$path").toURL().openStream()
            source.use { input -> file.outputStream().use(input::copyTo) }
        }
    }
    // Checks the fingerprints, and asks the website for what is still missing.
    val (detector, recognizer) = RecognitionFiles(folder).load {}
    FaceModel(detector, recognizer)
}
