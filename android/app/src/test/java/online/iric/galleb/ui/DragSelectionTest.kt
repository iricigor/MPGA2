package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Test

class DragSelectionTest {
    private val order = listOf("a", "b", "c", "d", "e")

    @Test
    fun `adds all photos up to the finger, and gives them back when it returns`() {
        val range = DragRange(order, start = "b", before = setOf("e"))
        assertEquals(setOf("e", "b", "c", "d"), range.chosen("d"))
        assertEquals(setOf("e", "b", "c"), range.chosen("c"))
        assertEquals(setOf("e", "a", "b"), range.chosen("a"))
        assertEquals(setOf("e", "b"), range.chosen("b"))
    }

    @Test
    fun `takes photos away when it starts on a chosen one`() {
        val range = DragRange(order, start = "d", before = setOf("a", "c", "d"))
        assertEquals(setOf("a"), range.chosen("b"))
        assertEquals(setOf("a", "c"), range.chosen("e"))
    }

    @Test
    fun `changes nothing when a photo is gone meanwhile`() {
        assertEquals(setOf("a"), DragRange(order, start = "b", before = setOf("a")).chosen("x"))
    }

    @Test
    fun `finds the photo at a place in a row`() {
        val photos = listOf(Photo("wide", "wide", width = 200, height = 100), Photo("tall", "tall", width = 50, height = 100))
        val row = PhotoLine.Row(photos, height = 100f, isSquare = false)
        val found = listOf(-5f, 0f, 199f, 202f, 204f, 255f, 900f).map { row.photoAt(it, gap = 6f).id }
        assertEquals(listOf("wide", "wide", "wide", "wide", "tall", "tall", "tall"), found)
    }
}
