package online.iric.galleb.gallery

import android.content.Context
import coil3.ImageLoader
import coil3.decode.DataSource
import coil3.decode.ImageSource
import coil3.fetch.Fetcher
import coil3.fetch.SourceFetchResult
import coil3.key.Keyer
import coil3.memory.MemoryCache
import java.io.File
import java.io.IOException
import okhttp3.Cache
import okhttp3.OkHttpClient
import okhttp3.Request
import okio.Buffer
import online.iric.galleb.BuildConfig

/**
 * The map service of the OpenStreetMap Foundation. Its rules ask for this address, visible credits, an app that tells
 * its name, and tiles that are kept for as long as the service says: https://operations.osmfoundation.org/policies/tiles/
 */
const val TILE_ADDRESS = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"

private const val APP_NAME = "Galleb/${BuildConfig.VERSION_NAME} (Android; +$WEBSITE)"

/** A square of the map. At each [zoom], the world is 2^[zoom] of them wide and high. */
data class MapTile(val zoom: Int, val column: Int, val row: Int)

/** Loads the map, which is public. The map service learns which tiles are needed and nothing about the photos. */
class MapTiles(private val http: OkHttpClient, private val address: String = TILE_ADDRESS) {
    suspend fun read(tile: MapTile): Buffer {
        val url = address.replace("{z}", "${tile.zoom}").replace("{x}", "${tile.column}").replace("{y}", "${tile.row}")
        return http.newCall(Request.Builder().url(url).header("User-Agent", APP_NAME).build()).await { response ->
            if (!response.isSuccessful) throw IOException("The map service answered with ${response.code}.")
            Buffer().apply { writeAll(response.body.source()) }
        }
    }

    /** Shows each [MapTile]. Shut it down after use. */
    fun imageLoader(context: Context): ImageLoader = ImageLoader.Builder(context)
        .components {
            add(Keyer<MapTile> { tile, _ -> "tile:${tile.zoom}/${tile.column}/${tile.row}" })
            add(
                Fetcher.Factory<MapTile> { tile, options, _ ->
                    Fetcher { SourceFetchResult(ImageSource(read(tile), options.fileSystem), mimeType = null, DataSource.NETWORK) }
                },
            )
        }
        .memoryCache { MemoryCache.Builder().maxSizeBytes(24L shl 20).build() }
        // The connection already keeps the tiles, and knows when they are outdated.
        .diskCache(null)
        .build()
}

/** @param folder keeps the tiles. Android may empty it. */
fun mapHttpClient(folder: File): OkHttpClient = OkHttpClient.Builder().cache(Cache(folder, 50L shl 20)).build()
