package online.iric.galleb.updates

import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.Duration
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import okhttp3.Request
import online.iric.galleb.gallery.await

private const val RELEASES = "https://github.com/iricigor/MPGA2/releases"
private const val MAX_APK_BYTES = 256L * 1024 * 1024
private const val MAX_METADATA_BYTES = 16L * 1024

@Serializable
data class UpdateRelease(
    val versionCode: Int,
    val versionName: String,
    val downloadUrl: String,
    val size: Long,
    val sha256: String,
) {
    fun validate() {
        if (versionCode < 2 || !versionName.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+")) ||
            size !in 1..MAX_APK_BYTES || !sha256.matches(Regex("[0-9a-f]{64}")) ||
            downloadUrl != "$RELEASES/download/android-v$versionName-$versionCode/galleb-release.apk"
        ) throw UpdateException(UpdateProblem.InvalidRelease)
    }
}

enum class UpdateProblem { Network, InvalidRelease, InvalidApk, Storage, InstallPermission, InstallerUnavailable, InstallIncomplete }

class UpdateException(val problem: UpdateProblem) : Exception(problem.name)

/** Separate from gallery HTTP: public downloads may redirect, but never downgrade HTTPS or carry a session token. */
fun updateHttpClient(): OkHttpClient = OkHttpClient.Builder()
    .followSslRedirects(false)
    .connectTimeout(Duration.ofSeconds(30))
    .readTimeout(Duration.ofSeconds(30))
    .callTimeout(Duration.ofMinutes(10))
    .build()

class UpdateClient(private val http: OkHttpClient = updateHttpClient()) {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun latest(): UpdateRelease? {
        try {
            return http.newCall(request("$RELEASES/latest/download/galleb-update.json")).await { response ->
                if (response.code == 404) return@await null
                if (!response.isSuccessful) throw UpdateException(UpdateProblem.Network)
                val body = response.body
                if (body.contentLength() > MAX_METADATA_BYTES) throw UpdateException(UpdateProblem.InvalidRelease)
                val source = body.source()
                source.request(MAX_METADATA_BYTES + 1)
                if (source.buffer.size > MAX_METADATA_BYTES) throw UpdateException(UpdateProblem.InvalidRelease)
                val release = try {
                    json.decodeFromString<UpdateRelease>(source.buffer.readUtf8())
                } catch (_: SerializationException) {
                    throw UpdateException(UpdateProblem.InvalidRelease)
                }
                release.validate()
                release
            }
        } catch (_: IOException) {
            throw UpdateException(UpdateProblem.Network)
        }
    }

    suspend fun download(release: UpdateRelease, destination: File, progress: (Long) -> Unit) {
        release.validate()
        val context = currentCoroutineContext()
        try {
            http.newCall(request(release.downloadUrl)).await { response ->
                var complete = false
                try {
                    context.ensureActive()
                    if (!response.isSuccessful) throw UpdateException(UpdateProblem.Network)
                    val body = response.body
                    val length = body.contentLength()
                    if (length != -1L && length != release.size) throw UpdateException(UpdateProblem.InvalidApk)
                    val digest = MessageDigest.getInstance("SHA-256")
                    var received = 0L
                    try {
                        destination.outputStream().use { output ->
                            body.byteStream().use { input ->
                                val buffer = ByteArray(64 * 1024)
                                while (true) {
                                    context.ensureActive()
                                    val count = try {
                                        input.read(buffer)
                                    } catch (_: IOException) {
                                        throw UpdateException(UpdateProblem.Network)
                                    }
                                    if (count == -1) break
                                    received += count
                                    if (received > release.size) throw UpdateException(UpdateProblem.InvalidApk)
                                    output.write(buffer, 0, count)
                                    digest.update(buffer, 0, count)
                                    progress(received)
                                }
                            }
                        }
                    } catch (_: IOException) {
                        throw UpdateException(UpdateProblem.Storage)
                    }
                    context.ensureActive()
                    val hash = digest.digest().joinToString("") { "%02x".format(it) }
                    if (received != release.size || hash != release.sha256) throw UpdateException(UpdateProblem.InvalidApk)
                    complete = true
                } finally {
                    if (!complete) destination.delete()
                }
            }
        } catch (_: IOException) {
            throw UpdateException(UpdateProblem.Network)
        }
    }

    private fun request(url: String): Request = Request.Builder()
        .url(url)
        .cacheControl(CacheControl.FORCE_NETWORK)
        .header("User-Agent", "Galleb-Android-Updater")
        .build()
}
