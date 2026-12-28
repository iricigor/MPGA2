package online.iric.galleb.ui

import online.iric.galleb.gallery.CLOSEST_ZOOM
import online.iric.galleb.gallery.Coordinates
import online.iric.galleb.gallery.MapTile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MapViewTest {
    private val prague = worldPoint(Coordinates(50.0875, 14.4213))
    private val lisbon = worldPoint(Coordinates(38.7223, -9.1393))
    private val view = MapView().apply { resize(360.0, 400.0) }

    @Test
    fun `shows all places, and a single one without going too close`() {
        view.fit(listOf(prague, lisbon))
        for (place in listOf(prague, lisbon)) {
            assertTrue(view.left(place.x) in 56.0..304.0)
            assertTrue(view.top(place.y) in 56.0..344.0)
        }
        assertFalse(view.wasMoved)
        assertEquals(view.level.toDouble(), view.zoom, 0.0)

        view.fit(listOf(prague))
        assertEquals(11.0, view.zoom, 0.0)
        assertEquals(180.0, view.left(prague.x), 0.001)
        assertEquals(200.0, view.top(prague.y), 0.001)
    }

    @Test
    fun `keeps the place below the fingers while it zooms, within the limits`() {
        view.fit(listOf(prague))
        view.zoomTo(12.5, 180.0, 200.0)
        view.drag(30.0, -40.0)
        assertTrue(view.wasMoved)
        assertEquals(210.0, view.left(prague.x), 0.001)
        assertEquals(160.0, view.top(prague.y), 0.001)
        view.zoomTo(9.0, 210.0, 160.0)
        assertEquals(210.0, view.left(prague.x), 0.001)
        assertEquals(160.0, view.top(prague.y), 0.001)
        view.zoomTo(30.0)
        assertEquals(CLOSEST_ZOOM, view.level)
        view.zoomTo(-3.0)
        assertEquals(1, view.level)
    }

    @Test
    fun `asks for the tiles in sight only`() {
        assertEquals(emptyList<MapTile>(), MapView().tiles(1))
        view.fit(listOf(prague))
        val tiles = view.tiles(view.level)
        assertTrue(tiles.size in 4..9)
        assertTrue(tiles.contains(MapTile(11, (prague.x * 2048).toInt(), (prague.y * 2048).toInt())))
        assertTrue(tiles.all { it.zoom == 11 })
    }

    @Test
    fun `goes around the world, but not beyond the poles`() {
        val fiji = worldPoint(Coordinates(-17.7, 179.5))
        view.fit(listOf(fiji))
        view.zoomTo(3.0)
        view.drag(-100.0, 0.0)
        assertTrue(view.x < 0.1)
        assertTrue(view.isInSight(fiji))
        assertEquals(80.0, view.left(view.nearest(fiji.x)), 0.001)
        assertTrue(view.tiles(3).any { it.column < 0 })
        view.drag(0.0, 100_000.0)
        assertEquals(0.0, view.top(0.0), 0.001)
        assertTrue(view.tiles(3).all { it.row in 0..7 })
    }
}
