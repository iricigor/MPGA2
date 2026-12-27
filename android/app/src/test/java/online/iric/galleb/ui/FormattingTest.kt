package online.iric.galleb.ui

import online.iric.galleb.auth.Provider
import org.junit.Assert.assertEquals
import org.junit.Test

class FormattingTest {
    @Test
    fun `writes file sizes like the website`() {
        assertEquals("1023 B", fileSize(1023))
        assertEquals("2 KB", fileSize(1536))
        assertEquals("1024 KB", fileSize(1024 * 1024 - 1))
        assertEquals("24.5 MB", fileSize(25_690_112))
    }

    @Test
    fun `takes initials from the first two words`() {
        assertEquals("AK", initials("  ada  king lovelace"))
        assertEquals("😀É", initials("😀 élan"))
        assertEquals("", initials(" "))
    }

    @Test
    fun `names the provider of this session when it is known`() {
        val linked = listOf("oauth_google", "microsoft", "google", "oauth_github")
        assertEquals(listOf(Provider.Google, Provider.Microsoft), signInProviders(linked, used = null))
        assertEquals(listOf(Provider.Microsoft), signInProviders(linked, Provider.Microsoft))
        assertEquals(listOf(Provider.Google), signInProviders(listOf("google"), Provider.Microsoft))
    }
}
