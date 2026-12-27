package online.iric.galleb.ui

import java.text.Collator
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.BestDate
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.albumDate
import online.iric.galleb.gallery.byPeriod

/** An album of the user. */
class OwnAlbum(val album: Album, val details: AlbumDetails, val date: BestDate?, val dateLabel: String)

/**
 * @property own in the wanted order.
 * @property periods the same albums by month; these have no order by name, so then the newest come first.
 * @property closed the albums that are not shared with the user.
 */
class ArrangedAlbums(val own: List<OwnAlbum>, val periods: List<Period<OwnAlbum>>, val closed: List<Album>)

fun ownAlbums(albums: List<Album>, dateLabel: (BestDate?) -> String): List<OwnAlbum> = albums.mapNotNull { album ->
    album.details?.let { details ->
        val date = albumDate(details)
        OwnAlbum(album, details, date, dateLabel(date))
    }
}

/** The albums whose title, location, description or date contains the [query]. */
fun arrangeAlbums(
    albums: List<Album>,
    query: String,
    sort: AlbumSort,
    dateLabel: (BestDate?) -> String,
): ArrangedAlbums {
    val words = query.trim()
    val names = Collator.getInstance()
    val own = ownAlbums(albums, dateLabel).filter { own ->
        listOf(own.album.title, own.details.location, own.details.description, own.dateLabel)
            .any { it.contains(words, ignoreCase = true) }
    }.sortedWith(compareBy(names) { it.album.title })
    val periods = byPeriod(own, newestFirst = sort != AlbumSort.Oldest) { it.date?.value }
    return ArrangedAlbums(
        own = if (sort == AlbumSort.Name) own else periods.flatMap { it.items },
        periods = periods,
        closed = albums.filter { it.details == null && it.title.contains(words, ignoreCase = true) }
            .sortedWith(compareBy(names) { it.title }),
    )
}