package online.iric.galleb.ui

import java.text.Collator
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.BestDate
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.SearchQuery
import online.iric.galleb.gallery.albumDate
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.fold
import online.iric.galleb.gallery.searchWords

/** An album of the user. */
class OwnAlbum(val album: Album, val details: AlbumDetails, val date: BestDate?, val dateLabel: String) {
    val texts: List<String> get() = listOf(album.title, details.location, details.description, dateLabel)
}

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

/** The albums that a search finds next to the photos, in the order of [own]. Filters are only about photos. */
fun matchingAlbums(own: List<OwnAlbum>, query: SearchQuery): List<OwnAlbum> {
    val words = searchWords(query.text)
    if (words.isEmpty() || query.filters.isNotEmpty()) return emptyList()
    return own.filter { album -> fold(album.texts.joinToString("\n")).let { text -> words.all { it in text } } }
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
    val own = ownAlbums(albums, dateLabel).filter { own -> own.texts.any { it.contains(words, ignoreCase = true) } }
        .sortedWith(compareBy(names) { it.album.title })
    val periods = byPeriod(own, newestFirst = sort != AlbumSort.Oldest) { it.date?.value }
    return ArrangedAlbums(
        own = if (sort == AlbumSort.Name) own else periods.flatMap { it.items },
        periods = periods,
        closed = albums.filter { it.details == null && it.title.contains(words, ignoreCase = true) }
            .sortedWith(compareBy(names) { it.title }),
    )
}

/** Whether the period at this [index] is the first one of its year in the list, whichever way that is sorted. */
fun List<Period<*>>.startsYear(index: Int): Boolean {
    val year = this[index].key?.take(4)
    return year != null && year != getOrNull(index - 1)?.key?.take(4)
}
