package online.iric.galleb.ui

import androidx.compose.runtime.saveable.SaverScope
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import online.iric.galleb.R
import online.iric.galleb.gallery.Corner
import online.iric.galleb.gallery.CropShape
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.NO_EDIT
import online.iric.galleb.gallery.PhotoSize
import online.iric.galleb.gallery.resultOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EditorStateTest {
    private val photo = PhotoSize(1200, 800)
    private val least = PhotoSize(0.05, 0.05)
    private val editor = EditorState(NO_EDIT).also { it.photo = photo }

    @Test
    fun `keeps every action as one step and tells what it did`() {
        editor.turnLeft()
        assertEquals(EditorMessage(R.string.edit_rotated, 270), editor.message)
        editor.turnRight()
        assertEquals(EditorMessage(R.string.edit_upright), editor.message)
        assertFalse(editor.isChanged)
        editor.straighten(-1)
        editor.straighten(-1)
        assertEquals(EditorMessage(R.string.edit_degrees, "−2"), editor.message)
        editor.straighten(-90)
        assertEquals(-45, editor.edit.angle)

        editor.undo()
        assertEquals(-2, editor.edit.angle)
        editor.redo()
        assertEquals(-45, editor.edit.angle)
        editor.reset()
        assertEquals(NO_EDIT, editor.edit)
        editor.undo()
        assertEquals(-45, editor.edit.angle)
    }

    @Test
    fun `comparing shows the original and changes nothing`() {
        editor.keep(NO_EDIT.copy(turns = 1, crop = FaceArea(0.1, 0.1, 0.5, 0.5), brightness = 10))
        val edit = editor.edit
        assertEquals("the crop tool shows what is cut off", edit.copy(crop = NO_EDIT.crop), editor.shown)
        editor.compare(true)
        assertEquals(NO_EDIT to false, editor.shown to editor.showsCrop)
        editor.compare(false)
        editor.choose(EditorTools.Color)
        assertEquals(edit to edit, editor.shown to editor.edit)
        // A slider that moves while the original is visible shows what it does.
        editor.compare(true)
        editor.show(edit.copy(brightness = 20))
        assertEquals(20, editor.shown.brightness)
        editor.drop()
        assertEquals(edit, editor.edit)
    }

    @Test
    fun `a chosen shape stays until a step with another one comes back`() {
        editor.choose(CropShape.Square)
        editor.moveCrop(editor.edit.crop, Corner.BottomRight, -0.2, 0.0, least)
        editor.keep()
        editor.turnRight()
        val result = editor.edit.resultOf(photo)
        assertEquals(1.0, result.width / result.height, 0.01)
        assertTrue(result.width < 800)
        editor.undo()
        assertEquals(CropShape.Square, editor.shape)
        repeat(2) { editor.undo() }
        assertEquals(NO_EDIT to CropShape.Free, editor.edit to editor.shape)

        editor.moveCrop(editor.edit.crop, Corner.TopLeft, 0.5, 0.9, least)
        editor.moveCrop(editor.edit.crop, null, -0.1, -5.0, least)
        editor.growCrop(-0.01, least)
        val crop = editor.edit.crop
        assertEquals(listOf(0.41, 0.01, 0.48), listOf(crop.x, crop.y, crop.width).map { Math.round(it * 1e6) / 1e6 })
    }

    @Test
    fun `improves the colors only when that helps`() {
        editor.enhance(intArrayOf(gray(0), gray(128), gray(255)))
        assertEquals(EditorMessage(R.string.edit_balanced, isVisible = true), editor.message)
        assertFalse(editor.isChanged)
        editor.enhance(intArrayOf(gray(60), gray(80), gray(100)))
        assertEquals(EditorMessage(R.string.edit_enhanced, isVisible = true), editor.message)
        assertTrue(editor.edit.contrast > 0)
    }

    @Test
    fun `survives when Android closes the app`() {
        val edited = EditorState(NO_EDIT.copy(angle = 2)).also { it.photo = photo }
        edited.choose(CropShape.SixteenToNine)
        edited.choose(EditorTools.Color)
        edited.keep(edited.edit.copy(contrast = 7))
        edited.undo()
        edited.show(edited.edit.copy(contrast = 50))
        val saved = with(EditorState.Saver) { SaverScope { true }.save(edited) }!!
        val restored = EditorState.Saver.restore(saved)!!
        assertEquals(edited.start, restored.start)
        assertEquals(0, restored.edit.contrast)
        assertEquals(edited.edit.crop, restored.edit.crop)
        assertEquals(CropShape.SixteenToNine to EditorTools.Color, restored.shape to restored.tools)
        restored.redo()
        assertEquals(7, restored.edit.contrast)
    }

    @Test
    fun `draws the shown part of the photo exactly into its place`() {
        val stage = Size(500f, 500f)
        // A picture with half as many pixels as the photo.
        val picture = Size(600f, 400f)
        val whole = placeOf(NO_EDIT, photo, stage, margin = 100f)
        assertEquals(Rect(Offset(100f, 150f), Size(300f, 200f)), whole)
        val turned = NO_EDIT.copy(turns = 1)
        val tall = placeOf(turned, photo, stage, margin = 100f)
        assertEquals(Rect(Offset(150f, 100f), Size(200f, 300f)), tall)
        val matrix = turned.onto(tall, photo, 600, 400)
        near(tall.topRight, matrix.map(Offset.Zero))
        near(tall.bottomRight, matrix.map(Offset(picture.width, 0f)))
        near(tall.topLeft, matrix.map(Offset(0f, picture.height)))

        val part = NO_EDIT.copy(crop = FaceArea(0.5, 0.0, 0.5, 1.0))
        val place = placeOf(part, photo, stage, margin = 0f)
        assertEquals(Rect(Offset(62.5f, 0f), Size(375f, 500f)), place)
        near(place.topLeft, part.onto(place, photo, 600, 400).map(Offset(300f, 0f)))
        near(place.bottomRight, part.onto(place, photo, 600, 400).map(Offset(600f, 400f)))
    }

    private fun gray(tone: Int) = (255 shl 24) or (tone * 0x010101)

    private fun near(expected: Offset, actual: Offset) = assertTrue("$actual", (expected - actual).getDistance() < 0.01f)
}
