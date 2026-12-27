package online.iric.galleb.ui

import online.iric.galleb.ui.theme.Appearance
import org.junit.Assert.assertEquals
import org.junit.Test

class AppearanceTest {
    @Test
    fun `uses the device theme only without a saved choice`() {
        listOf(null, "System", "unexpected").forEach {
            assertEquals(Appearance.Light, Appearance.restore(it, isDeviceDark = false))
            assertEquals(Appearance.Dark, Appearance.restore(it, isDeviceDark = true))
        }
        listOf(false, true).forEach {
            assertEquals(Appearance.Light, Appearance.restore("Light", isDeviceDark = it))
            assertEquals(Appearance.Dark, Appearance.restore("Dark", isDeviceDark = it))
        }
    }
}
