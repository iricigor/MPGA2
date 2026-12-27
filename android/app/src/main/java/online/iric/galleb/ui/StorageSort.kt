package online.iric.galleb.ui

import androidx.annotation.StringRes
import java.text.Collator
import java.util.Locale
import online.iric.galleb.R
import online.iric.galleb.gallery.AlbumUsage

/** The orders of the website's storage page, from src/storage-view.ts. */
enum class StorageSort(
    @StringRes val label: Int,
    private val isDescending: Boolean,
    /** Null sorts by title. */
    private val size: ((AlbumUsage) -> Long)?,
) {
    LargestTotal(R.string.storage_sort_largest, true, AlbumUsage::total),
    SmallestTotal(R.string.storage_sort_smallest, false, AlbumUsage::total),
    TitleAscending(R.string.storage_sort_title_ascending, false, null),
    TitleDescending(R.string.storage_sort_title_descending, true, null),
    LargestOriginals(R.string.storage_sort_largest_originals, true, AlbumUsage::original),
    SmallestOriginals(R.string.storage_sort_smallest_originals, false, AlbumUsage::original),
    LargestPreviews(R.string.storage_sort_largest_previews, true, AlbumUsage::preview),
    SmallestPreviews(R.string.storage_sort_smallest_previews, false, AlbumUsage::preview),
    LargestThumbnails(R.string.storage_sort_largest_thumbnails, true, AlbumUsage::thumbnail),
    SmallestThumbnails(R.string.storage_sort_smallest_thumbnails, false, AlbumUsage::thumbnail),
    ;

    /** Albums of equal size are in title order in both directions. */
    fun comparator(): Comparator<AlbumUsage> {
        val collator = Collator.getInstance()
        val byTitle = Comparator<AlbumUsage> { a, b -> collator.compare(a.title, b.title) }
        val order = size?.let { size -> compareBy<AlbumUsage> { size(it) } } ?: byTitle
        return (if (isDescending) order.reversed() else order).then(byTitle)
    }
}

/** The albums whose title contains the [query], ignoring case and surrounding spaces. */
fun List<AlbumUsage>.arranged(query: String, sort: StorageSort): List<AlbumUsage> {
    val locale = Locale.getDefault()
    val text = query.trim().lowercase(locale)
    return filter { it.title.lowercase(locale).contains(text) }.sortedWith(sort.comparator())
}