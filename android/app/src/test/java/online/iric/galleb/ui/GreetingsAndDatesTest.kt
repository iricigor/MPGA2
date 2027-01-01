package online.iric.galleb.ui

import java.time.LocalDate
import java.util.Locale
import kotlin.random.Random
import online.iric.galleb.auth.firstNameOf
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Test

class GreetingsAndDatesTest {
    @Test
    fun `writes complete dates as chosen`() {
        val date = LocalDate.of(2026, 3, 7)
        assertEquals("07.03.2026", DateStyle.European.format(date, Locale.US))
        assertEquals("07.03.2026", DateStyle.European.format(date, Locale.forLanguageTag("ar-EG")))
        assertEquals("2026-03-07", DateStyle.Iso.format(date, Locale.US))
        assertEquals("March 7, 2026", DateStyle.Phone.format(date, Locale.US))
    }

    @Test
    fun `photos of one day share their date, whatever their times are`() {
        val album = AlbumDetails(Role.Contributor, "", "", null, 1, null)
        val morning = Photo("m", "", captured = "2026-06-14 08:30")
        val evening = Photo("e", "", captured = "2026-06-14 21:05")
        assertEquals("2026-06-14", sharedDate(listOf(morning), album))
        assertEquals("2026-06-14", sharedDate(listOf(morning, evening, Photo("a", "", date = "2026-06-14")), album))
        assertEquals(null, sharedDate(listOf(morning, Photo("n", "", captured = "2026-06-15 08:30")), album))
        assertEquals("an upload is only an estimate", null, sharedDate(listOf(Photo("u", "", uploadedAt = "2026-06-14T10:00:00Z")), album))
    }

    @Test
    fun `wishes a good morning only in the morning`() {
        fun seen(hour: Int) = (0..200).map { VisitGreeting(Random(it)).at(hour) }.toSet()
        val always = setOf(Greeting.Hello, Greeting.WelcomeBack)
        assertEquals(always + Greeting.Morning, seen(5))
        assertEquals(always + Greeting.Morning, seen(11))
        assertEquals(always, seen(4))
        assertEquals(always, seen(12))
    }

    @Test
    fun `keeps a greeting until the morning ends`() {
        val greeting = (0..200).map { VisitGreeting(Random(it)) }.first { it.at(8) == Greeting.Morning }
        repeat(20) { assertEquals(Greeting.Morning, greeting.at(9)) }
        val later = greeting.at(13)
        assert(later != Greeting.Morning)
        repeat(20) { assertEquals(later, greeting.at(14)) }
    }

    @Test
    fun `greets by the first name only and never by an email address`() {
        assertEquals("Igor", firstNameOf(" Igor ", "Iric"))
        assertEquals("Mary Ann", firstNameOf("Mary Ann", "Smith"))
        assertEquals("Igor", firstNameOf("Igor Iric", null))
        assertEquals("", firstNameOf("igor@example.com", ""))
        assertEquals("", firstNameOf(null, "Iric"))
        assertEquals("", firstNameOf("  ", null))
    }
}
