package online.iric.galleb.recognition

import java.util.Base64

/** A file that face recognition needs. The Galleb website publishes it. */
data class RecognitionFile(val name: String, val bytes: Int, val sha256: String)

/**
 * The models are the same on every device: the website and this app check them against these fingerprints before use, so
 * that everybody calculates face data in exactly the same way. See src/recognition/models.ts, which has the same values.
 */
object FaceModels {
    /**
     * Names the models and the steps in FacePipeline.kt. Face data of different versions is never compared. A new version
     * needs the same change on the website, in the gallery API and in recognition/tests/expected.json.
     */
    const val VERSION = "yunet-2026may.sface-2021dec.1"

    /** Finds faces: YuNet, MIT licence. */
    val DETECTOR = RecognitionFile(
        "yunet-2026may-ebafce4e.onnx", 229_738, "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0",
    )

    /** Describes a face in numbers: SFace, Apache 2.0 licence. */
    val RECOGNIZER = RecognitionFile(
        "sface-2021dec-0ba9fbfa.onnx", 38_696_353, "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    )

    /** What the second model answers to [checkInput] on every device. */
    private val EXPECTED_ANSWER = FaceData.decode(
        "KhsaU8YHqQIf48j7ycRWmkPc1xTarvUx1kkXevYY3RTNAhGn4Tz7ItTbKCDCF7wQAKbt90YEFSjRcgARABPsStY12i/q6tABxhIG" +
            "5H8OFirnEjTs1zpD7Ryb/SwGTkv+yDIpLQ7nQL/vsAAXTyO0O3fjFBsw1/YNGvioKD72QRw=",
    )

    /** A pattern instead of a face, to check a device before it stores any results. */
    fun checkInput() = FloatArray(3 * FACE_SIDE * FACE_SIDE) { index ->
        val x = index % FACE_SIDE
        val y = index / FACE_SIDE % FACE_SIDE
        ((x * 7 + y * 13 + index / (FACE_SIDE * FACE_SIDE) * 29) % 256).toFloat()
    }

    /** Whether a device calculates like all others. */
    fun checkAnswer(data: FaceData): Boolean = data.similarity(EXPECTED_ANSWER) > 0.999
}

/** 128 numbers from -127 to 127 that describe a face. They are only ever compared with each other, never shown. */
class FaceData(val values: ByteArray) {
    init {
        require(values.size == SIZE)
    }

    /** The cosine similarity: 1 for the same direction, about 0 for unrelated faces. */
    fun similarity(other: FaceData): Double {
        var product = 0
        var own = 0
        var others = 0
        for (i in 0 until SIZE) {
            product += values[i] * other.values[i]
            own += values[i] * values[i]
            others += other.values[i] * other.values[i]
        }
        return product / kotlin.math.sqrt(own.toDouble() * others)
    }

    /** The text form in which face data is stored and sent. */
    fun encode(): String = Base64.getEncoder().encodeToString(values)

    /** Face data must not end up in a log by accident. */
    override fun toString() = "FaceData"

    companion object {
        const val SIZE = 128

        /** @throws IllegalArgumentException when the text is not face data. */
        fun decode(text: String) = FaceData(Base64.getDecoder().decode(text))
    }
}
