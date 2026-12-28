package online.iric.galleb.recognition

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtException
import ai.onnxruntime.OrtLoggingLevel
import ai.onnxruntime.OrtSession
import java.io.Closeable
import java.io.File
import java.nio.FloatBuffer

/** Reads the faces in one picture after another. */
interface FaceReader : Closeable {
    /** Returns null when this is no picture, or one that this device cannot decode. */
    suspend fun read(picture: ByteArray): List<ScannedFace>?
}

/** What a device needs for a scan. Tests replace it. */
interface FaceReading {
    /** Whether the runtime works on this device at all. */
    suspend fun isPossible(): Boolean

    /** How many bytes [open] has to download first. */
    suspend fun missingBytes(): Long

    /**
     * @param onProgress gets the number of downloaded bytes.
     * @throws ScanException when this device cannot recognize faces now.
     */
    suspend fun open(onProgress: (Long) -> Unit): FaceReader
}

/** Whether ONNX Runtime has a version for this processor. The app contains only the common one. */
fun hasRuntime(): Boolean = try {
    OrtEnvironment.getEnvironment()
    true
} catch (_: LinkageError) {
    false
}

/**
 * Runs the two models with ONNX Runtime, which also runs them on the website.
 *
 * @throws ScanException when the models do not work as expected on this device.
 */
class FaceModel(detector: File, recognizer: File) : Closeable {
    private val environment = OrtEnvironment.getEnvironment()
    private val sessions = mutableListOf<OrtSession>()
    private val detect: Model
    private val recognize: Model

    init {
        try {
            detect = open(detector)
            recognize = open(recognizer)
            val answer = toFaceData(recognize.run(FaceModels.checkInput(), FACE_SIDE, FACE_SIDE).getValue("fc1"))
            if (!FaceModels.checkAnswer(answer)) throw ScanException(ScanProblem.DifferentResults)
        } catch (e: OrtException) {
            close()
            throw ScanException(ScanProblem.NotStarted, e)
        } catch (e: IllegalArgumentException) {
            close()
            throw ScanException(ScanProblem.DifferentResults, e)
        } catch (e: ScanException) {
            close()
            throw e
        }
    }

    private fun open(file: File): Model {
        val session = OrtSession.SessionOptions().use { options ->
            options.setSessionLogLevel(OrtLoggingLevel.ORT_LOGGING_LEVEL_ERROR)
            // Leaves processors for the rest of the app.
            options.setIntraOpNumThreads((Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4))
            environment.createSession(file.path, options)
        }
        sessions += session
        val name = session.inputNames.single()
        return Model { input, height, width ->
            OnnxTensor.createTensor(environment, FloatBuffer.wrap(input), longArrayOf(1, 3, height.toLong(), width.toLong())).use { tensor ->
                session.run(mapOf(name to tensor)).use { answers ->
                    answers.associate { (key, value) ->
                        val values = (value as OnnxTensor).floatBuffer
                        key to FloatArray(values.remaining()).also(values::get)
                    }
                }
            }
        }
    }

    /** The faces in a picture that is upright. */
    fun read(picture: Pixels): List<ScannedFace> =
        findFaces(picture, detect).map { ScannedFace(faceArea(picture, it), readFace(picture, it, recognize)) }

    override fun close() = sessions.forEach(OrtSession::close)
}
