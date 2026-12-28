package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SlideshowTest {
    private val photos = List(20) { Photo("p$it", "$it.jpg") }

    @Test
    fun `shows every photo once in a shuffled order that begins with the current one`() {
        val order = shuffled(photos, "p7", seed = 1)
        assertEquals("p7", order.first().id)
        assertEquals(photos.toSet(), order.toSet())
        assertEquals(photos.size, order.size)
        assertNotEquals(photos, order)
        assertNotEquals(order, shuffled(photos, "p7", seed = 2))
        // The page is loaded again now and then, which must not disturb the order.
        assertEquals(order - photos[3], shuffled(photos - photos[3], "p7", seed = 1))
    }

    @Test
    fun `stops after the last photo and starts over from there only`() {
        val slideshow = Slideshow(isOn = true, first = "p0")
        slideshow.end(photos.last())
        assertFalse(slideshow.isPlaying)
        assertTrue(slideshow.hasEnded(photos.last()))
        assertFalse(slideshow.hasEnded(photos.first()))
        slideshow.play()
        assertTrue(slideshow.isPlaying)
        assertFalse(slideshow.hasEnded(photos.last()))
        slideshow.stop()
        assertFalse(slideshow.isOn || slideshow.isPlaying)
    }
}
