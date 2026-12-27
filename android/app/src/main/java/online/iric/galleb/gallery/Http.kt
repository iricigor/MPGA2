package online.iric.galleb.gallery

import java.io.IOException
import java.time.Duration
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Response

/** Neither the gallery API nor the photo storage redirects, so a redirect is never followed. */
fun galleryHttpClient(): OkHttpClient =
    OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        // The API needs more than the default 10 seconds to start after it has been idle.
        .readTimeout(Duration.ofSeconds(30))
        .build()

/** Runs the call and reads its response on a background thread. Cancelling the coroutine cancels the call. */
suspend fun <T> Call.await(read: (Response) -> T): T = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)

        override fun onResponse(call: Call, response: Response) =
            continuation.resumeWith(runCatching { response.use(read) })
    })
}
