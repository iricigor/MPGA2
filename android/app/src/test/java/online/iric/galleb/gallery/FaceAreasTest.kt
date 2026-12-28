package online.iric.galleb.gallery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class FaceAreasTest {
    private val area = FaceArea(0.1, 0.2, 0.2, 0.3)

    @Test
    fun `areas stay inside the photo while they are drawn, moved and resized`() {
        near(FaceArea(0.4, 0.0, 0.2, 0.5), areaBetween(0.6, -1.0, 0.4, 0.5))
        near(FaceArea(0.0, 0.7, 0.2, 0.3), area.moved(-1.0, 1.0))
        near(FaceArea(0.1, 0.2, 0.9, 0.4), area.resized(Corner.BottomRight, 5.0, 0.1, 0.05, 0.05))
        near(FaceArea(0.0, 0.3, 0.3, 0.2), area.resized(Corner.TopLeft, -5.0, 0.1, 0.05, 0.05))
        // A corner cannot pass the opposite one.
        near(FaceArea(0.25, 0.2, 0.05, 0.05), area.resized(Corner.BottomLeft, 5.0, -5.0, 0.05, 0.05))
        assertThrows(IllegalArgumentException::class.java) { FaceArea(0.5, 0.5, 1.5, 0.1) }
    }

    @Test
    fun `an area that is too small at the edge of the photo grows inwards`() {
        val atEnd = FaceArea(0.95, 0.88, 0.05, 0.12)
        val grown = atEnd.resized(Corner.BottomRight, 0.01, 0.01, 0.2, 0.2)
        near(FaceArea(0.8, 0.8, 0.2, 0.2), grown)
        near(FaceArea(0.0, 0.0, 1.0, 1.0), grown.resized(Corner.TopLeft, -5.0, -5.0, 0.2, 0.2))
        near(FaceArea(0.0, 0.0, 0.2, 0.2), FaceArea(0.0, 0.0, 0.05, 0.12).resized(Corner.TopLeft, 0.01, 0.01, 0.2, 0.2))
    }

    @Test
    fun `a stored area does not leave the photo because of its precision`() {
        val rounded = FaceArea(0.6666666, 0.3333333, 0.3333334, 0.1234567).rounded()
        assertEquals(FaceArea(0.66667, 0.33333, 0.33333, 0.12346), rounded)
    }

    @Test
    fun `a crop is a square around the face, inside the photo`() {
        assertEquals(FaceCrop(85, 35, 130), FaceArea(0.25, 0.25, 0.25, 0.5).cropOf(400, 200))
        assertEquals(FaceCrop(0, 0, 130), FaceArea(0.0, 0.0, 0.25, 0.5).cropOf(400, 200))
        assertEquals(FaceCrop(270, 70, 130), FaceArea(0.75, 0.5, 0.25, 0.5).cropOf(400, 200))
        assertEquals(FaceCrop(100, 0, 200), FaceArea(0.0, 0.0, 1.0, 1.0).cropOf(400, 200))
        assertEquals(1, FaceArea(0.5, 0.5, 0.0, 0.0).cropOf(1, 1).side)
    }

    private fun near(expected: FaceArea, actual: FaceArea) {
        assertEquals("x", expected.x, actual.x, 1e-9)
        assertEquals("y", expected.y, actual.y, 1e-9)
        assertEquals("width", expected.width, actual.width, 1e-9)
        assertEquals("height", expected.height, actual.height, 1e-9)
    }
}
