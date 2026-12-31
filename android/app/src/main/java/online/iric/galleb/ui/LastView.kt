package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo

/** What the viewer showed while the open photo was still in the album, with what the [page] knew about the photos. */
class LastView(val photos: List<Photo>, val page: AlbumPage) {
    fun placeOf(photoId: String?) = photos.indexOfFirst { it.id == photoId }
}

/** What follows a photo that has left the album: the next one of those [before] that is still there, or else the one before it. */
fun photoAfter(goneId: String?, before: List<Photo>, left: List<Photo>): Photo? {
    val leftById = left.associateBy { it.id }
    val place = before.indexOfFirst { it.id == goneId }
    return before.drop(place + 1).firstNotNullOfOrNull { leftById[it.id] }
        ?: before.take(maxOf(place, 0)).asReversed().firstNotNullOfOrNull { leftById[it.id] }
}
