package online.iric.galleb.ui

import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Uploader
import org.junit.Assert.assertEquals
import org.junit.Test

class UploaderTest {
    private val other = Uploader("u1", "Ana")
    private val self = Uploader("u2", "Bob", isSelf = true)

    @Test
    fun `leaves out the uploaders that the settings hide`() {
        fun shown(view: UploaderView, othersOnly: Boolean) =
            listOf(other, self, null).map { Photo("p", "p.jpg", uploader = it).uploaderInGrid(view, othersOnly) }
        for (view in listOf(UploaderView.Hover, UploaderView.Always)) {
            assertEquals(listOf(other, null, null), shown(view, othersOnly = true))
            assertEquals(listOf(other, self, null), shown(view, othersOnly = false))
        }
        assertEquals(listOf(null, null, null), shown(UploaderView.Never, othersOnly = false))
    }
}
