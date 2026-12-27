package online.iric.galleb.ui

import online.iric.galleb.gallery.AlbumUsage
import org.junit.Assert.assertEquals
import org.junit.Test

class StorageSortTest {
    private fun album(title: String, original: Long, preview: Long, thumbnail: Long) =
        AlbumUsage(title, title, original, preview, thumbnail, original + preview + thumbnail)

    private val albums = listOf(
        album("beach", 10, 300, 2),
        album("Coast", 500, 20, 1),
        album("Alps", 100, 10, 30),
        album("Äther", 100, 10, 30),
    )

    private fun titles(sort: StorageSort, query: String = "") = albums.arranged(query, sort).map { it.title }

    @Test
    fun `sorts by every column in both directions with ties in title order`() {
        val expected = mapOf(
            StorageSort.LargestTotal to listOf("Coast", "beach", "Alps", "Äther"),
            StorageSort.SmallestTotal to listOf("Alps", "Äther", "beach", "Coast"),
            StorageSort.TitleAscending to listOf("Alps", "Äther", "beach", "Coast"),
            StorageSort.TitleDescending to listOf("Coast", "beach", "Äther", "Alps"),
            StorageSort.LargestOriginals to listOf("Coast", "Alps", "Äther", "beach"),
            StorageSort.SmallestOriginals to listOf("beach", "Alps", "Äther", "Coast"),
            StorageSort.LargestPreviews to listOf("beach", "Coast", "Alps", "Äther"),
            StorageSort.SmallestPreviews to listOf("Alps", "Äther", "Coast", "beach"),
            StorageSort.LargestThumbnails to listOf("Alps", "Äther", "beach", "Coast"),
            StorageSort.SmallestThumbnails to listOf("Coast", "beach", "Alps", "Äther"),
        )
        assertEquals(expected, StorageSort.entries.associateWith { titles(it) })
    }

    @Test
    fun `search ignores case and surrounding spaces and keeps the order`() {
        assertEquals(listOf("Coast", "beach", "Alps"), titles(StorageSort.LargestTotal, "  A"))
        assertEquals(listOf("Äther"), titles(StorageSort.LargestTotal, " äTH "))
        assertEquals(4, titles(StorageSort.LargestTotal, "   ").size)
        assertEquals(emptyList<String>(), titles(StorageSort.LargestTotal, "al ps"))
    }
}