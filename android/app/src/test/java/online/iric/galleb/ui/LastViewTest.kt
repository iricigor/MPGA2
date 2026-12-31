package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LastViewTest {
    private fun photos(ids: String) = ids.map { Photo(it.toString(), "$it.jpg") }

    private fun after(gone: String, before: String, left: String) = photoAfter(gone, photos(before), photos(left))?.id

    @Test
    fun `goes on with the next photo that is still there`() {
        assertEquals("c", after("b", before = "abcd", left = "acd"))
        assertEquals("d", after("b", before = "abcd", left = "ad"))
        assertEquals("a", after("b", before = "bca", left = "a"))
    }

    @Test
    fun `goes back when no later photo is left`() {
        assertEquals("c", after("d", before = "abcd", left = "abc"))
        assertEquals("a", after("c", before = "abcd", left = "a"))
    }

    @Test
    fun `finds nothing in an empty album, and ignores new photos`() {
        assertNull(after("b", before = "abc", left = ""))
        assertEquals("c", after("b", before = "abc", left = "xacy"))
    }
}
