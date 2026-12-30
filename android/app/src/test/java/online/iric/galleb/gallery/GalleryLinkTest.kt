package online.iric.galleb.gallery

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GalleryLinkTest {
    private val site = "https://galleb.iric.online"
    private val photo = "000001798412170054123-2f1c8a52-4d5e-4c6f-9a7b-0123456789ab"

    @Test
    fun `reads the addresses that it writes`() {
        listOf(GalleryLink("split"), GalleryLink("split", photo), GalleryLink("split", "old_Photo-1")).forEach {
            assertEquals(it, GalleryLink.parse(it.address))
        }
        assertEquals("$site/albums/split/photos/$photo", GalleryLink("split", photo).address)
    }

    @Test
    fun `reads what messaging apps add to an address`() {
        assertEquals(GalleryLink("split"), GalleryLink.parse("$site/albums/split/"))
        assertEquals(GalleryLink("split", "1"), GalleryLink.parse("$site/albums/split/photos/1?utm_source=chat#top"))
    }

    @Test
    fun `shortens albums without replacing internal IDs in photo links`() {
        assertEquals("$site/a/k7m4", GalleryLink("split", alias = "k7m4").address)
        assertEquals("$site/albums/split/photos/$photo", GalleryLink("split", photo, "k7m4").address)
        assertEquals(GalleryLink(null, alias = "z8x7w"), GalleryLink.parse("$site/a/z8x7w/?utm_source=chat#top"))
        assertNull(GalleryLink.parse("$site/a/k0m4"))
    }

    @Test
    fun `ignores every other address`() {
        listOf(
            null,
            "",
            site,
            "$site/privacy",
            "$site/albums/",
            "$site/albums/split/photos",
            "$site/albums/split/people",
            "$site/albums/a%2Fb",
            "$site/albums/žaba",
            "$site/albums/${"a".repeat(101)}",
            "$site.example.com/albums/split",
            "https://gallebxiric.online/albums/split",
            "http://galleb.iric.online/albums/split",
            "https://user@galleb.iric.online/albums/split",
            "https://example.com/?next=$site/albums/split",
        ).forEach { assertNull(it, GalleryLink.parse(it)) }
    }

    @Test
    fun `tells demo albums apart`() = runTest {
        val album = DemoGallery("Demo", "demo@example.com").createAlbum(AlbumInput("Trip", "", "", ""))
        assertTrue(checkNotNull(GalleryLink.parse(GalleryLink(album.id).address)).isDemo)
    }
}
