package online.iric.galleb.ui.theme

import android.content.Context
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.res.stringResource
import online.iric.galleb.R

enum class Appearance {
    System, Light, Dark;

    fun isDark(systemDark: Boolean): Boolean = when (this) {
        System -> systemDark
        Light -> false
        Dark -> true
    }

    companion object {
        fun restore(saved: String?): Appearance = entries.find { it.name == saved } ?: System
    }
}

class AppearanceSettings(context: Context) {
    private val preferences = context.getSharedPreferences("appearance", Context.MODE_PRIVATE)
    var selected by mutableStateOf(Appearance.restore(preferences.getString("mode", null)))
        private set

    fun select(value: Appearance) {
        preferences.edit().putString("mode", value.name).apply()
        selected = value
    }
}

val LocalAppearance = staticCompositionLocalOf<AppearanceSettings?> { null }

@Composable
fun AppearanceSelector() {
    val settings = LocalAppearance.current ?: return
    Text(stringResource(R.string.appearance))
    FlowRow {
        Appearance.entries.forEach { mode ->
            val label = when (mode) {
                Appearance.System -> R.string.appearance_system
                Appearance.Light -> R.string.appearance_light
                Appearance.Dark -> R.string.appearance_dark
            }
            FilterChip(
                selected = settings.selected == mode,
                onClick = { settings.select(mode) },
                label = { Text(stringResource(label)) },
            )
        }
    }
}
