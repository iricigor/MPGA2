package online.iric.galleb.ui

import online.iric.galleb.ui.theme.Appearance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppearanceTest {
    @Test
    fun `restores each persisted choice with System as default`() {
        assertEquals(Appearance.System, Appearance.restore(null))
        assertEquals(Appearance.System, Appearance.restore("unexpected"))
        Appearance.entries.forEach { assertEquals(it, Appearance.restore(it.name)) }
    }

    @Test
    fun `only System follows live device theme changes`() {
        assertFalse(Appearance.System.isDark(false))
        assertTrue(Appearance.System.isDark(true))
        listOf(false, true).forEach {
            assertFalse(Appearance.Light.isDark(it))
            assertTrue(Appearance.Dark.isDark(it))
        }
    }
}
