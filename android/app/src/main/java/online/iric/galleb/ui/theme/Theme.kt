package online.iric.galleb.ui.theme

import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** The colors of the website, from public/appearance.css. They are neutral, so that the photos bring the color. */
@Immutable
class Palette(
    val page: Color,
    val surface: Color,
    val subtle: Color,
    val text: Color,
    val muted: Color,
    val border: Color,
    val controlBorder: Color,
    val accent: Color,
    val onAccent: Color,
    val warning: Tint,
    val error: Tint,
)

/** The colors of a message. */
@Immutable
class Tint(val background: Color, val border: Color, val text: Color)

private val light = Palette(
    page = Color(0xFFF6F6F6),
    surface = Color(0xFFFFFFFF),
    subtle = Color(0xFFE4E4E4),
    text = Color(0xFF1F1F1F),
    muted = Color(0xFF595959),
    border = Color(0xFFDCDCDC),
    controlBorder = Color(0xFF767676),
    accent = Color(0xFF0B5CAD),
    onAccent = Color(0xFFFFFFFF),
    warning = Tint(Color(0xFFFFF8E1), Color(0xFFE0C060), Color(0xFF242424)),
    error = Tint(Color(0xFFFDF0F0), Color(0xFFE3A5A8), Color(0xFFA4262C)),
)

private val dark = Palette(
    page = Color(0xFF161616),
    surface = Color(0xFF1F1F1F),
    subtle = Color(0xFF333333),
    text = Color(0xFFF2F2F2),
    muted = Color(0xFFB5B5B5),
    border = Color(0xFF363636),
    controlBorder = Color(0xFF7D7D7D),
    accent = Color(0xFF7DB8F5),
    onAccent = Color(0xFF0E1C2B),
    warning = Tint(Color(0xFF392E16), Color(0xFFAB8738), Color(0xFFF3F6FA)),
    error = Tint(Color(0xFF421F28), Color(0xFFBC7279), Color(0xFFFFB4AB)),
)

private val LocalPalette = staticCompositionLocalOf { light }

val palette: Palette
    @Composable
    @ReadOnlyComposable
    get() = LocalPalette.current

private val typography = Typography().run {
    val body = bodyLarge.copy(fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp)
    copy(bodyLarge = body, labelLarge = body.copy(fontWeight = FontWeight.SemiBold))
}

/** Looks like the website, in its light or dark colors. */
@Composable
fun GallebTheme(appearance: Appearance, content: @Composable () -> Unit) {
    val isDark = appearance == Appearance.Dark
    val activity = LocalActivity.current as? ComponentActivity
    DisposableEffect(activity, isDark) {
        activity?.styleSystemBars(isDark)
        onDispose { }
    }
    Colors(isDark, content)
}

/** Shows the [content] in the dark colors, whatever the rest of the app looks like. */
@Composable
fun DarkSurroundings(content: @Composable () -> Unit) {
    val wasDark = LocalPalette.current === dark
    val activity = LocalActivity.current as? ComponentActivity
    DisposableEffect(activity, wasDark) {
        activity?.styleSystemBars(isDark = true)
        onDispose { activity?.styleSystemBars(wasDark) }
    }
    Colors(isDark = true, content)
}

private fun ComponentActivity.styleSystemBars(isDark: Boolean) = enableEdgeToEdge(
    statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT) { isDark },
    navigationBarStyle = SystemBarStyle.auto(0xE6FFFFFF.toInt(), 0x801B1B1B.toInt()) { isDark },
)

@Composable
private fun Colors(isDark: Boolean, content: @Composable () -> Unit) {
    val colors = if (isDark) dark else light
    val base = if (isDark) darkColorScheme() else lightColorScheme()
    MaterialTheme(
        colorScheme = base.copy(
            primary = colors.accent,
            onPrimary = colors.onAccent,
            background = colors.page,
            onBackground = colors.text,
            surface = colors.surface,
            onSurface = colors.text,
            surfaceVariant = colors.subtle,
            onSurfaceVariant = colors.muted,
            surfaceContainer = colors.surface,
            surfaceContainerLow = colors.surface,
            surfaceContainerHigh = colors.surface,
            surfaceTint = colors.surface,
            outline = colors.controlBorder,
            outlineVariant = colors.border,
            error = colors.error.text,
            errorContainer = colors.error.background,
            onErrorContainer = colors.error.text,
        ),
        typography = typography,
    ) {
        CompositionLocalProvider(LocalPalette provides colors, LocalContentColor provides colors.text, content = content)
    }
}

@Composable
fun Modifier.pageBackground(): Modifier = background(palette.page)
