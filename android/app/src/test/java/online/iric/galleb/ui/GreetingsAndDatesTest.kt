package online.iric.galleb.ui

import java.time.LocalDate
import java.util.Locale
import kotlin.random.Random
import online.iric.galleb.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
    fun `wishes a good morning only in the morning`() {
        fun seen(hour: Int) = (0..200).map { Greeting(Random(it)).text(GreetingChoice.Varied, hour) }.toSet()
        val always = setOf(R.string.greeting_hello, R.string.greeting_welcome_back)
        assertEquals(always + R.string.greeting_morning, seen(5))
        assertEquals(always + R.string.greeting_morning, seen(11))
        assertEquals(always, seen(4))
        assertEquals(always, seen(12))
    }

    @Test
    fun `keeps a greeting until the choice changes or the morning ends`() {
        val greeting = (0..200).map { Greeting(Random(it)) }
            .first { it.text(GreetingChoice.Varied, 8) == R.string.greeting_morning }
        repeat(20) { assertEquals(R.string.greeting_morning, greeting.text(GreetingChoice.Varied, 9)) }
        val later = greeting.text(GreetingChoice.Varied, 13)
        assert(later != R.string.greeting_morning)
        repeat(20) { assertEquals(later, greeting.text(GreetingChoice.Varied, 14)) }
        assertEquals(R.string.greeting_hello, greeting.text(GreetingChoice.Hello, 14))
        assertNull(greeting.text(GreetingChoice.Off, 14))
    }
}
