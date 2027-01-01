package online.iric.galleb.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import online.iric.galleb.gallery.Photo

/**
 * The photos for work that goes through all of them, such as their months and rows. It stays the same list while only
 * details arrive, which happens many times in a large album. So look up a photo again to show its name or its rights.
 */
@Composable
fun rememberArranged(photos: List<Photo>): List<Photo> {
    val arranged = remember { ArrangedPhotos() }
    return remember(photos) { arranged.update(photos) }
}

/** Keeps the photos until one of them needs another place. */
class ArrangedPhotos {
    private var photos = emptyList<Photo>()

    fun update(latest: List<Photo>): List<Photo> {
        if (latest.size != photos.size || latest.indices.any { !latest[it].hasPlaceOf(photos[it]) }) photos = latest
        return photos
    }
}

/** Compares what decides where a photo is, how much space it gets, and whether it is still the same picture. */
private fun Photo.hasPlaceOf(other: Photo) = this === other ||
    id == other.id &&
    date == other.date && captured == other.captured && fileDate == other.fileDate && uploadedAt == other.uploadedAt &&
    width == other.width && height == other.height && shownWidth == other.shownWidth && shownHeight == other.shownHeight &&
    (editVersion ?: 0) == (other.editVersion ?: 0)
