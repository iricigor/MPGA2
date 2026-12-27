package online.iric.galleb.gallery

import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink

const val MAX_PHOTO_BYTES = 25_000_000
const val MAX_PHOTO_PIXELS = 50_000_000L

/** @property modified when the file was last changed, as an ISO instant, or empty when that is not known. */
data class UploadFile(val name: String, val bytes: ByteArray, val modified: String = "") {
    fun validate() {
        if (bytes.isEmpty()) rejectUpload("The photo is empty or corrupt.")
        if (bytes.size > MAX_PHOTO_BYTES) rejectUpload("Photos must be at most 25 MB.")
        val jpeg = bytes.size >= 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte()
        val png = bytes.size >= 8 && bytes.take(8).toByteArray().contentEquals(
            byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10),
        )
        fun text(start: Int, count: Int) = String(bytes, start, count, Charsets.ISO_8859_1)
        val webp = bytes.size >= 12 && text(0, 4) == "RIFF" && text(8, 4) == "WEBP"
        val heif = bytes.size >= 16 && text(4, 4) == "ftyp"
        if (!jpeg && !png && !webp && !heif) rejectUpload("Choose a still JPEG, PNG, WebP or HEIC photo.")
        if (heif) {
            val length = ((bytes[0].toInt() and 255).toLong() shl 24) or
                ((bytes[1].toInt() and 255).toLong() shl 16) or
                ((bytes[2].toInt() and 255).toLong() shl 8) or (bytes[3].toInt() and 255).toLong()
            if (length < 16 || length > bytes.size || length % 4 != 0L) rejectUpload("The HEIC container is corrupt.")
            val brands = listOf(text(8, 4)) + (16 until length.toInt() step 4).map { text(it, 4) }
            if (brands.any { it in listOf("msf1", "hevc", "hevx", "hevm", "hevs", "avis") } ||
                brands.none { it == "heic" || it == "heix" }
            ) rejectUpload("Only single HEVC still HEIC photos are supported, not sequences or other HEIF codecs.")
        }
        // The API authoritatively checks decoding, dimensions, pages and HEVC still support.
    }

    fun body(progress: (Int) -> Unit): RequestBody = object : RequestBody() {
        override fun contentType() = "application/octet-stream".toMediaType()
        override fun contentLength() = bytes.size.toLong()
        override fun writeTo(sink: BufferedSink) {
            var position = 0
            while (position < bytes.size) {
                val count = minOf(64 * 1024, bytes.size - position)
                sink.write(bytes, position, count)
                position += count
                progress((position.toLong() * 100 / bytes.size).toInt())
            }
        }
    }
}

fun rejectUpload(message: String): Nothing = throw GalleryException(Problem.Failed(400, message))

class UploadSource(val name: String, val read: suspend () -> UploadFile)

enum class UploadStage { Queued, Reading, Uploading, Processing, Succeeded, Failed }

data class UploadItem(
    val id: String, val albumId: String, val albumTitle: String, val batch: String, val index: Int,
    val name: String, val stage: UploadStage = UploadStage.Queued, val percent: Int = 0,
    val attempt: Int = 0, val problem: Problem? = null, val canRetry: Boolean = false,
)

/** One in-memory, ordered queue per account. Retries retain the server's batch/index identity. */
class UploadQueue(
    scope: CoroutineScope,
    private val send: suspend (UploadItem, UploadFile, (Int) -> Unit) -> Unit,
    private val changed: suspend (String) -> Unit,
    private val lostAccess: () -> Unit,
) {
    private val _items = MutableStateFlow<List<UploadItem>>(emptyList())
    val items = _items.asStateFlow()
    private val sources = mutableMapOf<String, UploadSource>()
    private val jobs = Channel<String>(Channel.UNLIMITED)
    private var running: Job? = null

    init {
        scope.launch {
            for (id in jobs) {
                val item = _items.value.find { it.id == id } ?: continue
                val source = sources[id] ?: continue
                running = launch {
                    try {
                        update(id) { it.copy(stage = UploadStage.Reading, problem = null, canRetry = false) }
                        val file = source.read()
                        file.validate()
                        update(id) { it.copy(name = file.name) }
                        for (attempt in 0..2) {
                            update(id) { it.copy(stage = UploadStage.Uploading, percent = 0, attempt = attempt) }
                            try {
                                send(item, file) { percent ->
                                    update(id) { it.copy(percent = percent, stage = if (percent == 100) UploadStage.Processing else UploadStage.Uploading) }
                                }
                                update(id) { it.copy(stage = UploadStage.Succeeded, percent = 100) }
                                sources.remove(id)
                                changed(item.albumId)
                                break
                            } catch (e: GalleryException) {
                                if (e.problem.isTemporary && attempt < 2) delay(500L shl attempt) else throw e
                            }
                        }
                    } catch (e: GalleryException) {
                        if (e.problem == Problem.NoAccess || e.problem is Problem.SignedOut) {
                            clear()
                            lostAccess()
                        } else {
                            val retryable = e.problem.isTemporary
                            update(id) { it.copy(stage = UploadStage.Failed, problem = e.problem, canRetry = retryable) }
                            if (!retryable) sources.remove(id)
                            changed(item.albumId)
                        }
                    }
                }
                running?.join()
            }
        }
    }

    fun clear() {
        sources.clear()
        _items.value = emptyList()
        running?.cancel()
    }

    fun enqueue(album: Album, selected: List<UploadSource>) {
        if (album.details?.role?.canEdit != true) throw GalleryException(Problem.Failed(403, "You do not have upload permission."))
        val batch = UUID.randomUUID().toString()
        val added = selected.mapIndexed { index, source ->
            UploadItem(UUID.randomUUID().toString(), album.id, album.title, batch, index, source.name)
                .also { sources[it.id] = source }
        }
        _items.update { it + added }
        added.forEach { jobs.trySend(it.id).getOrThrow() }
    }

    fun retry(id: String) {
        val item = _items.value.find { it.id == id } ?: return
        if (item.stage != UploadStage.Failed || !item.canRetry || id !in sources) return
        update(id) { it.copy(stage = UploadStage.Queued, canRetry = false, problem = null) }
        jobs.trySend(id).getOrThrow()
    }

    private fun update(id: String, change: (UploadItem) -> UploadItem) =
        _items.update { list -> list.map { if (it.id == id) change(it) else it } }
}
