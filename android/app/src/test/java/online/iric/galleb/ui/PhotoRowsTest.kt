package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoRowsTest {
    @Test
    fun `fills every row but the last from edge to edge`() {
        val ratios = listOf(1.5f, 1.5f, 0.67f, 1.33f, 1.78f, 0.75f, 1.5f, 3f, 0.5f, 1f)
        val rows = photoRows(ratios, width = 360f, wanted = 120f, gap = 6f)
        assertEquals(ratios.size, rows.sumOf { it.count })
        var first = 0
        for (row in rows.dropLast(1)) {
            val photos = ratios.subList(first, first + row.count)
            assertEquals(360f, photos.sum() * row.height + 6f * (row.count - 1), 0.01f)
            assertTrue("${row.height}", row.height in 70f..190f)
            first += row.count
        }
    }

    @Test
    fun `does not enlarge a few photos to fill the last row`() {
        assertEquals(listOf(PhotoRow(1, 120f)), photoRows(listOf(1f), width = 360f, wanted = 120f, gap = 6f))
        assertEquals(1, photoRows(listOf(1.5f, 1.3f), width = 360f, wanted = 120f, gap = 6f).size)
        assertTrue(photoRows(emptyList(), width = 360f, wanted = 120f, gap = 6f).isEmpty())
    }

    @Test
    fun `gives extreme and unknown photos a usable shape`() {
        assertEquals(3f, Photo("p", "p", width = 9000, height = 1000).ratio)
        assertEquals(0.5f, Photo("p", "p", width = 100, height = 1000).ratio)
        assertEquals(4f / 3, Photo("p", "p").ratio)
    }
}