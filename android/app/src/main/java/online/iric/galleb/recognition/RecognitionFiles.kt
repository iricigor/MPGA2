package online.iric.galleb.recognition

import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.Duration
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import online.iric.galleb.gallery.WEBSITE
import online.iric.galleb.gallery.await

/** Why a device or its connection cannot scan photos now. */
enum class ScanProblem(val isUnsuitable: Boolean = false) {
    /** There is no version of the runtime for the processor of this device. */
    NoRuntime(isUnsuitable = true),
    NotStarted(isUnsuitable = true),

    /** The device calculates other results than all others, so nobody could compare them. */
    DifferentResults(isUnsuitable = true),
    Offline,
    FilesUnavailable,

    /** The website sent something else than the known models. */
    FilesUnexpected,
    NoSpace,
}

class ScanException(val problem: ScanProblem, cause: Throwable? = null) : Exception(problem.name, cause)

/** Separate from the gallery's: the website needs no session token. */
fun recognitionHttpClient(): OkHttpClient = OkHttpClient.Builder()
    .followSslRedirects(false)
    .connectTimeout(Duration.ofSeconds(30))
    .readTimeout(Duration.ofSeconds(60))
    .build()

/**
 * The models on this device. They come from the Galleb website before the first scan and stay in the cache, which the
 * user and Android may empty at any time.
 */
class RecognitionFiles(
    private val folder: File,
    private val http: OkHttpClient = recognitionHttpClient(),
    private val origin: String = WEBSITE,
    private val files: List<RecognitionFile> = listOf(FaceModels.DETECTOR, FaceModels.RECOGNIZER),
) {
    /** How many bytes the next [load] has to download. */
    suspend fun missingBytes(): Long = withContext(Dispatchers.IO) {
        files.filter { folder.resolve(it.name).length() != it.bytes.toLong() }.sumOf { it.bytes.toLong() }
    }

    /**
     * Returns the models in the order of the list, and checks the fingerprint of each one every time.
     *
     * @param onProgress gets the number of downloaded bytes.
     * @throws ScanException when a file cannot be downloaded or is not the expected one.
     */
    suspend fun load(onProgress: (Long) -> Unit): List<File> = withContext(Dispatchers.IO) {
        folder.mkdirs()
        // Models of earlier versions, and downloads that did not end.
        folder.listFiles()?.filter { file -> files.none { it.name == file.name } }?.forEach(File::delete)
        var before = 0L
        files.map { model ->
            ensureActive()
            val file = folder.resolve(model.name)
            if (file.length() != model.bytes.toLong() || file.fingerprint() != model.sha256) {
                file.delete()
                download(model, file) { onProgress(before + it) }
                before += model.bytes
            }
            file
        }
    }

    private suspend fun download(model: RecognitionFile, target: File, onProgress: (Long) -> Unit) {
        val part = folder.resolve("${model.name}.part")
        try {
            http.newCall(Request.Builder().url("$origin/recognition/${model.name}").build()).await { response ->
                if (!response.isSuccessful) throw ScanException(ScanProblem.FilesUnavailable)
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(64 * 1024)
                var received = 0L
                response.body.byteStream().use { input ->
                    storing(part::outputStream).use { output ->
                        while (true) {
                            // Cancelling the coroutine cancels the call, which ends the next read.
                            val count = input.read(buffer)
                            if (count == -1) break
                            received += count
                            if (received > model.bytes) throw ScanException(ScanProblem.FilesUnexpected)
                            storing { output.write(buffer, 0, count) }
                            digest.update(buffer, 0, count)
                            onProgress(received)
                        }
                    }
                }
                if (received != model.bytes.toLong() || digest.hex() != model.sha256) throw ScanException(ScanProblem.FilesUnexpected)
            }
            if (!part.renameTo(target)) throw ScanException(ScanProblem.NoSpace)
        } catch (e: IOException) {
            throw ScanException(ScanProblem.Offline, e)
        } finally {
            part.delete()
        }
    }

    private fun <T> storing(action: () -> T): T = try {
        action()
    } catch (e: IOException) {
        throw ScanException(ScanProblem.NoSpace, e)
    }

    private fun File.fingerprint(): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        inputStream().use { input ->
            while (true) {
                val count = input.read(buffer)
                if (count == -1) return digest.hex()
                digest.update(buffer, 0, count)
            }
        }
    }

    private fun MessageDigest.hex() = digest().joinToString("") { "%02x".format(it) }
}
