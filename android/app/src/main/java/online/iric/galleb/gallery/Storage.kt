package online.iric.galleb.gallery

import java.time.Instant
import kotlinx.serialization.Serializable

/**
 * @property hasFavorites false when the gallery service has none yet.
 * @property hasSearch false when the gallery service cannot search yet.
 */
data class AlbumListing(
    val items: List<Album>, val canCreate: Boolean, val canViewStorage: Boolean,
    val hasFavorites: Boolean = false, val hasSearch: Boolean = false, val hasOverview: Boolean = false,
)

@Serializable
data class MediaUsage(val original: Long, val preview: Long, val thumbnail: Long, val total: Long) {
    fun validate() {
        require(listOf(original, preview, thumbnail, total).all { it >= 0 })
        require(Math.addExact(Math.addExact(original, preview), thumbnail) == total)
    }
}

@Serializable
data class AlbumUsage(
    val id: String,
    val title: String,
    val original: Long,
    val preview: Long,
    val thumbnail: Long,
    val total: Long,
) {
    val files: MediaUsage get() = MediaUsage(original, preview, thumbnail, total)
}

@Serializable
data class StorageUsage(
    val measuredAt: String,
    val albums: List<AlbumUsage>,
    val unassigned: MediaUsage,
    val blobs: MediaUsage,
    val tableEstimate: Long,
) {
    fun validated(): StorageUsage = apply {
        Instant.parse(measuredAt)
        require(tableEstimate >= 0)
        blobs.validate()
        unassigned.validate()
        albums.forEach { it.files.validate() }
        require(albums.map { it.id }.distinct().size == albums.size)
        fun sum(value: (MediaUsage) -> Long): Long =
            albums.fold(value(unassigned)) { total, album -> Math.addExact(total, value(album.files)) }
        require(sum { it.original } == blobs.original)
        require(sum { it.preview } == blobs.preview)
        require(sum { it.thumbnail } == blobs.thumbnail)
    }
}
