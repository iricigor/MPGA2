package online.iric.galleb.gallery

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink

const val MAX_PHOTO_BYTES = 25_000_000
const val MAX_PHOTO_PIXELS = 50_000_000L
internal const val TOO_LARGE = "Photos must be at most 25 MB."

/** @property modified when the file was last changed, as an ISO instant, or empty when that is not known. */
data class UploadFile(val name: String, val bytes: ByteArray, val modified: String = "") {
    /** Whether it is a HEIC photo, provided that it is valid. The server needs a lot of memory to decode one. */
    val isHeic: Boolean get() = bytes.size >= 16 && text(4, 4) == "ftyp"

    private fun text(start: Int, count: Int) = String(bytes, start, count, Charsets.ISO_8859_1)

    fun validate() {
        if (bytes.isEmpty()) rejectUpload("The photo is empty or corrupt.")
        if (bytes.size > MAX_PHOTO_BYTES) rejectUpload(TOO_LARGE)
        val jpeg = bytes.size >= 3 && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() && bytes[2] == 0xff.toByte()
        val png = bytes.size >= 8 && bytes.take(8).toByteArray().contentEquals(
            byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10),
        )
        val webp = bytes.size >= 12 && text(0, 4) == "RIFF" && text(8, 4) == "WEBP"
        if (!jpeg && !png && !webp && !isHeic) rejectUpload("Choose a still JPEG, PNG, WebP or HEIC photo.")
        if (isHeic) {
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

    /** @param sent gets how many bytes were sent so far. It runs on a thread of the HTTP client. */
    fun body(sent: (Long) -> Unit): RequestBody = object : RequestBody() {
        override fun contentType() = "application/octet-stream".toMediaType()
        override fun contentLength() = bytes.size.toLong()
        override fun writeTo(sink: BufferedSink) {
            var position = 0
            while (position < bytes.size) {
                val count = minOf(64 * 1024, bytes.size - position)
                sink.write(bytes, position, count)
                position += count
                sent(position.toLong())
            }
        }
    }
}

fun rejectUpload(message: String): Nothing = throw GalleryException(Problem.Failed(400, message))

/** What a chosen photo tells about itself before it is read. [size] is null when that is not known. */
data class UploadFacts(val name: String, val size: Long?, val isHeic: Boolean)

/** A chosen photo. It is read only when its turn comes, and again if it is needed later once more. */
interface UploadSource {
    suspend fun facts(): UploadFacts

    /**
     * Without its size, a photo needs twice as much memory for a moment.
     *
     * @return null if it does not have the size that [facts] told
     */
    suspend fun read(facts: UploadFacts): UploadFile?
}