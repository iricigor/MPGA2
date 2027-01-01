package online.iric.galleb.gallery

import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class PhotoLinksTest {
    private val image = PhotoImage("a", "p", PhotoVariant.Thumbnail)
    private val start = Instant.parse("2026-07-14T10:00:00Z")
    private var phoneTime = start
    private var count = 0
    private val links = PhotoLinks(
        fetch = { PhotoLink("https://storage.example/${++count}".toHttpUrl(), start + Duration.ofMinutes(5)) },
        now = { phoneTime },
    )

    @Test
    fun `reuses a link until shortly before it expires`() = runBlocking {
        val first = links.url(image)
        phoneTime = start + Duration.ofSeconds(269)
        assertEquals(first, links.url(image))
        phoneTime = start + Duration.ofSeconds(270)
        assertNotEquals(first, links.url(image))
    }

    @Test
    fun `uses a link that arrived with its photo until shortly before it expires`() = runBlocking {
        val link = PhotoLink("https://storage.example/known".toHttpUrl(), start + Duration.ofMinutes(5))
        assertEquals(false, links.knows(image))
        links.keep(image, link)
        assertEquals(true, links.knows(image))
        assertEquals(link.url, links.url(image))
        phoneTime = start + Duration.ofSeconds(270)
        assertEquals(false, links.knows(image))
        assertEquals("https://storage.example/1", links.url(image).toString())
    }

    @Test
    fun `replaces a link that the storage refused`() = runBlocking {
        val first = links.url(image)
        val second = links.url(image, fresh = true)
        assertNotEquals(first, second)
        assertEquals(second, links.url(image))
    }

    @Test
    fun `works on a phone whose clock is ahead`() = runBlocking {
        phoneTime = start + Duration.ofDays(1)
        assertEquals("https://storage.example/1", links.url(image).toString())
    }
}
