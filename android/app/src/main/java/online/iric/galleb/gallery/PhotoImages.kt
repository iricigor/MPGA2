package online.iric.galleb.gallery

import android.content.Context
import coil3.ImageLoader
import coil3.decode.DataSource
import coil3.decode.ImageSource
import coil3.fetch.FetchResult
import coil3.fetch.Fetcher
import coil3.fetch.SourceFetchResult
import coil3.key.Keyer
import coil3.request.Options
import coil3.request.crossfade
import java.io.IOException
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okio.Buffer

/** Shows each [PhotoImage]. The photos are private, so they are kept in memory and never on the disk. */
fun photoImageLoader(context: Context, photos: PhotoReader): ImageLoader =
    ImageLoader.Builder(context)
        .components {
            add(Keyer<PhotoImage> { image, _ -> image.cacheKey })
            add(Fetcher.Factory<PhotoImage> { image, options, _ -> PhotoFetcher(image, options, photos) })
        }
        .diskCache(null)
        .crossfade(true)
        .build()

private class PhotoFetcher(
    private val image: PhotoImage,
    private val options: Options,
    private val photos: PhotoReader,
) : Fetcher {
    override suspend fun fetch(): FetchResult =
        SourceFetchResult(ImageSource(photos.read(image), options.fileSystem), mimeType = null, DataSource.NETWORK)
}

/** The photo storage works, but does not give this photo. */
class PhotoRefused : IOException("The photo storage refused a new link.")

/** Downloads photos from the photo storage. */
class PhotoDownloads(private val links: PhotoLinks, private val http: OkHttpClient) : PhotoReader {
    override suspend fun read(image: PhotoImage): Buffer =
        download(links.url(image))
            ?: download(links.url(image, fresh = true))
            ?: throw PhotoRefused()

    override fun keep(image: PhotoImage, link: PhotoLink) = links.keep(image, link)

    override fun knows(image: PhotoImage) = links.knows(image)

    /** Returns null when the photo storage refuses the link, for example because it has expired. */
    private suspend fun download(url: HttpUrl): Buffer? =
        http.newCall(Request.Builder().url(url).build()).await { response ->
            if (response.isSuccessful) Buffer().apply { writeAll(response.body.source()) } else null
        }
}
