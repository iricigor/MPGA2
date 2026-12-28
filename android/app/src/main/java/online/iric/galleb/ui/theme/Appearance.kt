package online.iric.galleb.ui.theme

import android.content.Context
import android.content.res.Configuration
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import online.iric.galleb.R
import online.iric.galleb.ui.IconAction

enum class Appearance {
    Light, Dark;

    companion object {
        /** Without a saved choice, which includes the former "System", the theme of the device is used. */
        fun restore(saved: String?, isDeviceDark: Boolean): Appearance =
            entries.find { it.name == saved } ?: if (isDeviceDark) Dark else Light
    }
}

/** The accent colors of the website, from src/look.css: for buttons and links, and for the text on them. */
enum class Accent(@StringRes val label: Int, val light: Long, val dark: Long, val onDark: Long) {
    Blue(R.string.accent_blue, 0xFF0B5CAD, 0xFF7DB8F5, 0xFF0E1C2B),
    Teal(R.string.accent_teal, 0xFF0A6668, 0xFF6FCFC8, 0xFF062322),
    Green(R.string.accent_green, 0xFF2A6A34, 0xFF8DCF8F, 0xFF0C2410),
    Amber(R.string.accent_amber, 0xFF874A00, 0xFFEFB561, 0xFF2B1A00),
    Rose(R.string.accent_rose, 0xFFA52A55, 0xFFF49BB4, 0xFF330D1B),
    Violet(R.string.accent_violet, 0xFF6640B2, 0xFFBFA9F4, 0xFF1F1239);

    fun color(isDark: Boolean) = Color(if (isDark) dark else light)
}

/** Like the website, saves the first appearance at once, so that later changes of the device theme have no effect. */
class AppearanceSettings(context: Context) {
    private val preferences = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    var selected by mutableStateOf(Appearance.restore(preferences.getString("mode", null), context.isDeviceDark()))
        private set
    var accent by mutableStateOf(preferences.getString("accent", null).let { saved -> Accent.entries.find { it.name == saved } } ?: Accent.Blue)
        private set

    init {
        select(selected)
    }

    fun select(value: Appearance) {
        preferences.edit().putString("mode", value.name).apply()
        selected = value
    }

    fun selectAccent(value: Accent) {
        preferences.edit().putString("accent", value.name).apply()
        accent = value
    }
}

private fun Context.isDeviceDark() =
    resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

val LocalAppearance = staticCompositionLocalOf<AppearanceSettings?> { null }

@Composable
fun AppearanceToggle() {
    val settings = LocalAppearance.current ?: return
    val dark = settings.selected == Appearance.Dark
    IconAction(
        if (dark) R.drawable.appearance_moon else R.drawable.appearance_sun,
        stringResource(if (dark) R.string.switch_to_light_theme else R.string.switch_to_dark_theme),
        onClick = { settings.select(if (dark) Appearance.Light else Appearance.Dark) },
    )
}
