package online.iric.galleb.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class PagesNearTest {
    @Test
    fun `begins with the open photo and goes on with its neighbors`() {
        assertEquals(listOf(10, 11, 9, 12, 8, 13, 7, 14, 6, 15, 5), pagesNear(10, count = 100, isSlideshow = false))
    }

    @Test
    fun `goes around the ends, like the viewer`() {
        assertEquals(listOf(0, 1, 99, 2, 98, 3, 97, 4, 96, 5, 95), pagesNear(0, count = 100, isSlideshow = false))
        assertEquals(listOf(1, 2, 0), pagesNear(1, count = 3, isSlideshow = false))
        assertEquals(listOf(0), pagesNear(0, count = 1, isSlideshow = false))
    }

    @Test
    fun `looks ahead in a slideshow`() {
        assertEquals(listOf(98, 99, 0), pagesNear(98, count = 100, isSlideshow = true))
    }
}
