package online.iric.galleb.ui.theme

import android.content.Context
import android.content.res.Configuration
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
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

/** Like the website, saves the first appearance at once, so that later changes of the device theme have no effect. */
class AppearanceSettings(context: Context) {
    private val preferences = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    var selected by mutableStateOf(Appearance.restore(preferences.getString("mode", null), context.isDeviceDark()))
        private set

    init {
        select(selected)
    }

    fun select(value: Appearance) {
        preferences.edit().putString("mode", value.name).apply()
        selected = value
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
