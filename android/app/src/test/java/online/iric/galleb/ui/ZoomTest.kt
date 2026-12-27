package online.iric.galleb.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ZoomTest {
    private val zoom = Zoom()

    @Test
    fun `keeps the point between the fingers in place`() {
        change(factor = 2f, centroid = Offset(700f, 1000f))
        assertEquals(2f, zoom.scale)
        assertEquals(Offset(-200f, 0f), zoom.offset)
        change(factor = 1.5f, centroid = Offset(300f, 1000f))
        assertEquals(3f, zoom.scale)
        assertEquals(Offset(-200f, 0f), zoom.offset)
        assertTrue(zoom.isActive)
    }

    @Test
    fun `never leaves an empty space beside the photo`() {
        change(factor = 2f, pan = Offset(9000f, 9000f))
        // The photo is now wider than its space, but not higher.
        assertEquals(Offset(500f, 0f), zoom.offset)
        change(factor = 2f, pan = Offset(-9000f, -9000f))
        assertEquals(Offset(-1500f, -500f), zoom.offset)
    }

    @Test
    fun `stays between the normal and the largest size`() {
        change(factor = 100f, centroid = Offset.Zero)
        assertEquals(5f, zoom.scale)
        change(factor = 0.001f, centroid = Offset.Unspecified)
        assertEquals(1f, zoom.scale)
        assertEquals(0f, zoom.offset.getDistance())
        assertFalse(zoom.isActive)
    }

    private fun change(factor: Float, centroid: Offset = Offset(500f, 1000f), pan: Offset = Offset.Zero) =
        zoom.change(centroid, factor, pan, photo = Size(1000f, 750f), stage = Size(1000f, 2000f))
}
