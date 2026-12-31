package online.iric.galleb.gallery

import java.nio.ByteBuffer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay

/**
 * A chosen photo.
 *
 * @property content photos with the same content are exact copies.
 * @property size how large it really is, while [told] is what the phone says about it.
 * @property onRead runs while it is read.
 */
internal class ChosenPhoto(
    val name: String,
    val content: Int,
    val isHeic: Boolean = false,
    val size: Int = 1000,
    private val told: Long? = size.toLong(),
    private val onRead: suspend () -> Unit = {},
) : UploadSource {
    var reads = 0
        private set

    val file get() = UploadFile(
        name,
        ByteBuffer.allocate(size).apply {
            if (isHeic) putInt(16).put("ftypheic".toByteArray()).putInt(0) else put(byteArrayOf(-1, -40, -1))
            putInt(content)
        }.array(),
    )

    override suspend fun facts() = UploadFacts(name, told, isHeic)

    override suspend fun read(facts: UploadFacts): UploadFile? {
        reads++
        onRead()
        return if (facts.size == null || facts.size == size.toLong()) file else null
    }
}

internal fun demoGallery() = DemoGallery("Demo Admin", "demo.admin@example.com") { file ->
    PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
}

/** A gallery whose uploads end only when the test says so, or after [time] milliseconds. */
internal class FakeGallery(private val time: Long? = null) : GallerySource by demoGallery() {
    inner class Upload(
        val albumId: String, val batch: String, val index: Int, private val file: UploadFile, val sent: (Long) -> Unit,
    ) {
        val name = file.name
        val size = file.bytes.size
        val answer = CompletableDeferred<Unit>()
        var isCancelled = false

        /** The gallery keeps the photo, also if nobody gets to know about it. */
        fun store() {
            known[albumId to sha256(file.bytes)] = KnownPhoto(sha256(file.bytes), "p-${"$index".padStart(9, '0')}-$batch", name)
        }

        fun succeed() {
            store()
            answer.complete(Unit)
        }

        fun fail(problem: Problem, cause: Throwable? = null) {
            answer.completeExceptionally(GalleryException(problem, cause))
        }
    }

    val known = mutableMapOf<Pair<String, String>, KnownPhoto>()
    /** Every attempt, in the order they began. */
    val uploads = mutableListOf<Upload>()
    var onUpload: () -> Unit = {}
    /** The digests of each question. */
    val questions = mutableListOf<Collection<String>>()
    var questionTime = 0L
    var questionProblem: Problem? = null
    val restored = mutableListOf<String>()
    val unrestorable = mutableSetOf<String>()
    var accessProblem: Problem? = null

    fun know(albumId: String, photo: ChosenPhoto, name: String = photo.name, inBin: Boolean = false): KnownPhoto {
        val digest = sha256(photo.file.bytes)
        return KnownPhoto(digest, "known-$name", name, inBin).also { known[albumId to digest] = it }
    }

    override suspend fun addPhoto(albumId: String, batch: String, index: Int, file: UploadFile, sent: (Long) -> Unit): String {
        val upload = Upload(albumId, batch, index, file, sent)
        uploads += upload
        onUpload()
        if (time != null) {
            delay(time)
            upload.succeed()
        }
        try {
            upload.answer.await()
        } catch (error: CancellationException) {
            upload.isCancelled = true
            throw error
        }
        return "p"
    }

    override suspend fun findPhotos(albumId: String, digests: Collection<String>): List<KnownPhoto> {
        questions += digests
        delay(questionTime)
        questionProblem?.let { throw GalleryException(it) }
        return digests.mapNotNull { known[albumId to it] }
    }

    override suspend fun restorePhoto(albumId: String, photoId: String) {
        accessProblem?.let { throw GalleryException(it) }
        restored += photoId
        if (photoId in unrestorable) throw GalleryException(Problem.Failed(404, "The photo does not exist."))
    }
}
