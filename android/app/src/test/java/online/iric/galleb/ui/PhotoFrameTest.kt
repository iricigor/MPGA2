package online.iric.galleb.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.key.Key
import online.iric.galleb.gallery.Corner
import online.iric.galleb.gallery.FaceArea
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoFrameTest {
    /** A wide photo with bars above and below it. */
    private val frame = PhotoFrame(Rect(0f, 100f, 400f, 300f), Size(400f, 400f), leastSide = 20f)

    /** The same one, enlarged so that only its right half is visible. */
    private val enlarged = PhotoFrame(Rect(-400f, 0f, 400f, 400f), Size(400f, 400f), leastSide = 20f)
    private val area = FaceArea(0.5, 0.5, 0.25, 0.25)

    @Test
    fun `a box stays on the same part of the photo when it is enlarged`() {
        assertEquals(Rect(200f, 200f, 300f, 250f), frame.boxOf(area))
        assertEquals(Rect(0f, 200f, 200f, 300f), enlarged.boxOf(area))
        near(area, frame.drawn(Offset(300f, 250f), Offset(200f, 200f)))
        near(area, enlarged.drawn(Offset(0f, 200f), Offset(200f, 300f)))
        // The bars are not part of the photo.
        near(FaceArea(0.0, 0.0, 0.25, 0.5), frame.drawn(Offset(0f, 0f), Offset(100f, 200f)))
    }

    @Test
    fun `a finger moves and resizes a box`() {
        near(FaceArea(0.6, 0.4, 0.25, 0.25), frame.moved(area, Offset(40f, -20f)))
        near(FaceArea(0.55, 0.4, 0.25, 0.25), enlarged.moved(area, Offset(40f, -40f)))
        near(FaceArea(0.5, 0.4, 0.35, 0.35), frame.resized(area, Corner.TopRight, Offset(40f, -20f)))
        // It stays large enough for a finger, 20 pixels on every side.
        near(FaceArea(0.5, 0.5, 0.05, 0.1), frame.resized(area, Corner.BottomRight, Offset(-900f, -900f)))
        near(FaceArea(0.49, 0.49, 0.27, 0.27), frame.grown(area, 0.01))
        near(FaceArea(0.51, 0.51, 0.23, 0.23), frame.grown(area, -0.01))
        assertTrue(frame.isTooSmall(FaceArea(0.0, 0.0, 0.04, 0.5)))
    }

    @Test
    fun `a new box is a square in the middle of what is visible`() {
        assertEquals(Rect(175f, 175f, 225f, 225f), frame.boxOf(frame.newBox()))
        assertEquals(Rect(150f, 150f, 250f, 250f), enlarged.boxOf(enlarged.newBox()))
    }

    @Test
    fun `arrow keys move and resize a box`() {
        near(area.copy(x = 0.49), frame.steered(area, Key.DirectionLeft, resizes = false, isSmall = false))
        near(area.copy(y = 0.502), frame.steered(area, Key.DirectionDown, resizes = false, isSmall = true))
        near(area.copy(width = 0.26), frame.steered(area, Key.DirectionRight, resizes = true, isSmall = false))
        near(area.copy(height = 0.24), frame.steered(area, Key.DirectionUp, resizes = true, isSmall = false))
        assertNull(frame.steered(area, Key.Tab, resizes = false, isSmall = false))
    }

    @Test
    fun `a finger takes hold of a corner, of the box or of the photo`() {
        val box = Rect(100f, 100f, 200f, 200f)
        assertEquals(Grip.Edge(Corner.TopLeft), gripAt(Offset(80f, 110f), box, reach = 24f))
        assertEquals(Grip.Edge(Corner.BottomRight), gripAt(Offset(220f, 220f), box, reach = 24f))
        assertEquals(Grip.Box, gripAt(Offset(150f, 110f), box, reach = 24f))
        assertEquals(Grip.Nothing, gripAt(Offset(150f, 80f), box, reach = 24f))
        // The middle of a small box still moves it.
        assertEquals(Grip.Box, gripAt(Offset(110f, 110f), Rect(100f, 100f, 120f, 120f), reach = 24f))
        assertEquals(Grip.Nothing, gripAt(Offset(110f, 110f), null, reach = 24f))
    }

    private fun near(expected: FaceArea, actual: FaceArea?) {
        val values = listOf(expected, actual!!).map { listOf(it.x, it.y, it.width, it.height).toDoubleArray() }
        assertArrayEquals("$actual instead of $expected", values[0], values[1], 1e-6)
    }
}
