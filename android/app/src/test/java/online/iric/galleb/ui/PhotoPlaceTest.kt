package online.iric.galleb.ui

import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoPlaceTest {
    /** A month and 20 rows with one photo each: the photo p5 is in line 5. */
    private val lines = (1..20).map { Photo("p$it", "") }.let { photos ->
        listOf(PhotoLine.Month(Period("2026-07", photos))) + photos.map { PhotoLine.Row(listOf(it), 100f, isSquare = true) }
    }

    private fun near(shown: IntRange) = photosNear(lines, shown).map { it.drop(1).toInt() }

    @Test
    fun `starts with the photos on the screen, then takes those below and above them`() {
        assertEquals((10..12) + (13..18) + (4..9), near(10..12))
        assertEquals("With a large screen as many as it shows", (9..16) + (17..20) + (1..8), near(9..16))
    }

    @Test
    fun `looks ahead from the top of the page, and back from its end`() {
        assertEquals((0..5).drop(1), near(-1..-1))
        assertEquals((1..3) + (4..9), near(-1..3))
        assertEquals((18..20) + (12..17), near(18..21))
        assertEquals(emptyList<Int>(), near(IntRange.EMPTY))
    }
}
