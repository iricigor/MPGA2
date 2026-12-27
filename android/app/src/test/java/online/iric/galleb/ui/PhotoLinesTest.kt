package online.iric.galleb.ui

import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoLinesTest {
    private val may = Period("2026-05", photos(1..5))
    private val june = Period("2026-06", photos(6..18))

    @Test
    fun `every photo is shown once and in order, below its month`() {
        for (isSquare in listOf(false, true)) {
            val lines = photoLines(listOf(may, june), width = 400f, size = 120f, isSquare, gap = 6f)
            assertEquals(listOf("2026-05", "2026-06"), lines.filterIsInstance<PhotoLine.Month>().map { it.period.key })
            assertEquals(PhotoLine.Month(may), lines.first())
            assertEquals(may.items + june.items, lines.filterIsInstance<PhotoLine.Row>().flatMap { it.photos })
            assertTrue(lines.filterIsInstance<PhotoLine.Row>().none { it.photos.any(may.items::contains) && it.photos.any(june.items::contains) })
        }
    }

    @Test
    fun `rows are never wider than the page`() {
        for (isSquare in listOf(false, true)) {
            for (width in listOf(90f, 328f, 1120f)) {
                photoLines(listOf(may, june), width, size = 200f, isSquare, gap = 6f).filterIsInstance<PhotoLine.Row>().forEach { row ->
                    val used = row.photos.map(row::width).sum() + 6f * (row.photos.size - 1)
                    assertTrue("$used in $width", used <= width + 0.01f)
                }
            }
        }
    }

    @Test
    fun `squares fill the page with as many columns as fit`() {
        val rows = photoLines(listOf(june), width = 390f, size = 124f, isSquare = true, gap = 6f).filterIsInstance<PhotoLine.Row>()
        assertEquals(listOf(3, 3, 3, 3, 1), rows.map { it.photos.size })
        assertEquals(126f, rows.last().height)
    }

    private fun photos(ids: IntRange) = ids.map {
        val isPortrait = it % 3 == 0
        Photo("p$it", "$it.jpg", canDelete = false, "image/jpeg", width = if (isPortrait) 300 else 400, height = if (isPortrait) 400 else 300)
    }
}