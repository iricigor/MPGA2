package online.iric.galleb.gallery

import kotlin.math.abs
import kotlin.math.max
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoEditTest {
    @Serializable
    private class SizeCase(val width: Double, val height: Double) {
        val size get() = PhotoSize(width, height)
    }

    @Serializable
    private class PlaceCase(val x: Double, val y: Double)

    @Serializable
    private class AreaCase(val area: FaceArea, val shown: FaceArea?, val source: FaceArea)

    @Serializable
    private class GeometryCase(
        val photo: SizeCase, val edit: PhotoEdit, val right: PhotoEdit, val frame: SizeCase, val result: SizeCase,
        val corner: PlaceCase, val areas: List<AreaCase>,
    )

    @Serializable
    private class PixelCase(val from: List<Int>, val to: List<Int>)

    @Serializable
    private class ColorCase(
        val brightness: Int, val contrast: Int, val saturation: Int, val rows: List<List<Double>>, val offset: Double,
        val pixels: List<PixelCase>,
    )

    @Serializable
    private class SliderCase(val brightness: Int, val contrast: Int, val saturation: Int)

    @Serializable
    private class AutomaticCase(val name: String, val pixels: List<Int>, val colors: SliderCase)

    @Serializable
    private class Cases(val geometry: List<GeometryCase>, val colors: List<ColorCase>, val automatic: List<AutomaticCase>)

    // The website and the API come to the same numbers in tests/photo-edit.test.ts.
    private val cases = Json.decodeFromString<Cases>(
        checkNotNull(javaClass.getResource("/photo-edits.json")).readText(),
    )
    private val photo = PhotoSize(1200, 800)

    @Test
    fun `the app calculates edits as the API does`() {
        for (case in cases.geometry) {
            val size = case.photo.size
            assertEquals(case.right, case.edit.turnedRight())
            assertEquals(case.edit, case.edit.turnedRight().turnedLeft())
            near(case.frame.size, case.edit.frameOf(size))
            assertEquals(case.result.size, case.edit.resultOf(size))
            val corner = case.edit.sourcePoint(size, PhotoPoint(0.0, 0.0))
            assertEquals(case.corner.x, corner.x, 1e-9)
            assertEquals(case.corner.y, corner.y, 1e-9)
            val back = case.edit.shownPoint(size, corner)
            assertEquals(0.0, max(abs(back.x), abs(back.y)), 1e-9)
            for (area in case.areas) {
                assertEquals(area.shown, case.edit.shownArea(size, area.area))
                assertEquals(area.source, case.edit.sourceArea(size, area.area))
            }
        }
    }

    @Test
    fun `the app calculates colors as the API does`() {
        for (case in cases.colors) {
            val edit = NO_EDIT.copy(brightness = case.brightness, contrast = case.contrast, saturation = case.saturation)
            val colors = edit.colors()
            case.rows.flatten().zip(colors.rows.flatten()).forEach { (expected, actual) -> assertEquals(expected, actual, 1e-12) }
            assertEquals(case.offset, colors.offset, 1e-12)
            for ((from, to) in case.pixels.map { it.from to it.to }) assertEquals(pixelOf(to), colors.applyTo(pixelOf(from)))
        }
        for (case in cases.automatic) {
            val pixels = case.pixels.chunked(4).map(::pixelOf).toIntArray()
            val edit = NO_EDIT.copy(angle = 4, contrast = 90).withAutoColors(pixels)
            assertEquals(case.name, listOf(case.colors.brightness, case.colors.contrast, case.colors.saturation, 4),
                listOf(edit.brightness, edit.contrast, edit.saturation, edit.angle))
        }
    }

    @Test
    fun `the colors have the form that Android uses`() {
        val values = NO_EDIT.copy(contrast = 100).colors().toFloats()
        assertEquals(listOf(2f, 0f, 0f, 0f, -127.5f), values.take(5))
        assertEquals(listOf(0f, 0f, 0f, 1f, 0f), values.takeLast(5))
    }

    @Test
    fun `crops keep their shape while they are resized, in the direction of the photo`() {
        assertNull(CropShape.Free.ratioIn(photo))
        assertEquals(1.0, CropShape.Original.ratioIn(photo)!!, 0.0)
        val least = PhotoSize(0.05, 0.05)
        fun shapeOf(edit: PhotoEdit) = edit.resultOf(photo).let { it.width / it.height }
        for ((shape, lying) in listOf(CropShape.Square to 1.0, CropShape.FourToThree to 4.0 / 3, CropShape.SixteenToNine to 16.0 / 9)) {
            for ((turns, expected) in listOf(0 to lying, 1 to 1 / lying)) {
                val turned = NO_EDIT.copy(turns = turns)
                val ratio = shape.ratioIn(turned.frameOf(photo))!!
                val crop = NO_EDIT.crop.croppedTo(ratio)
                assertEquals(expected, shapeOf(turned.copy(crop = crop)), 0.01)
                assertEquals(1.0, max(crop.width, crop.height), 1e-9)
                val smaller = crop.resizedTo(ratio, Corner.BottomRight, -0.3, -0.05, least)
                assertEquals(PhotoPoint(crop.x, crop.y), PhotoPoint(smaller.x, smaller.y))
                assertEquals(crop.width - 0.3, smaller.width, 1e-9)
                val larger = smaller.resizedTo(ratio, Corner.TopLeft, -5.0, -5.0, least)
                assertEquals(expected, shapeOf(turned.copy(crop = larger)), 0.01)
            }
        }
    }

    @Test
    fun `a movement is one step to undo, and a new change removes what could be done again`() {
        val start = NO_EDIT.copy(angle = 3)
        var history = EditHistory(start)
        assertEquals(false to false, history.canUndo to history.canRedo)
        for (brightness in listOf(10, 20, 30)) history = history.showing(history.current.copy(brightness = brightness))
        history = history.keeping().keeping()
        assertEquals(30, history.showing(history.current.copy(brightness = 70)).dropping().current.brightness)
        history = history.undone()
        assertEquals(start, history.current)
        assertEquals(false to true, history.canUndo to history.canRedo)
        assertEquals(30, history.redone().current.brightness)
        history = history.keeping(history.current.copy(contrast = 5))
        assertTrue(history.canUndo)
        assertFalse(history.canRedo)
        assertEquals(start.copy(contrast = 5), history.current)
    }

    @Test
    fun `the size of a photo that is stored lying down comes from its picture`() {
        val lying = Photo("p1", "a.jpg", width = 4000, height = 3000)
        assertEquals(PhotoSize(3000, 4000), lying.uprightSize(PhotoSize(1536, 2048)))
        assertEquals(PhotoSize(4000, 3000), lying.uprightSize(PhotoSize(2048, 1536)))
        assertEquals(PhotoSize(20, 10), lying.copy(width = 0).uprightSize(PhotoSize(20, 10)))
    }

    private fun near(expected: PhotoSize, actual: PhotoSize) {
        assertEquals(expected.width, actual.width, 1e-6)
        assertEquals(expected.height, actual.height, 1e-6)
    }

    private fun pixelOf(color: List<Int>) = (255 shl 24) or (color[0] shl 16) or (color[1] shl 8) or color[2]
}
