package online.iric.galleb.gallery

import java.time.LocalDate

/** Knows the photos of the demo, which are all in memory. */
class DemoOverview(private val albums: () -> List<Pair<Album, List<Photo>>>) : PhotoOverview {
    override suspend fun step(cursor: String?) =
        OverviewStep(albums().flatMap { (album, photos) -> overviewOf(album, photos) }, cursor = null)

    override suspend fun onThisDay(today: LocalDate): List<OverviewPhoto> = albums().flatMap { (album, photos) ->
        val certain = photos.filter { photo -> album.details?.let { photoDate(photo, it) }?.source?.isEstimate == false }
        overviewOf(album, certain).filter { isSameDayBefore(it.date, today) }
    }

    override suspend fun open(photos: List<OverviewPhoto>): List<Favorite> {
        val known = albums().flatMap { (album, shown) -> shown.map { Favorite(it, album.id, album.title) } }
            .associateBy { it.albumId to it.photo.id }
        return photos.mapNotNull { known[it.albumId to it.id] }
    }
}
