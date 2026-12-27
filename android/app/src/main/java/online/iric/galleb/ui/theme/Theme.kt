package online.iric.galleb.ui.theme

import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** The colors of the website, from public/appearance.css and the page background in index.html. */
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
    val topGlow: Color,
    val bottomGlow: Color,
)

/** The colors of a message. */
@Immutable
class Tint(val background: Color, val border: Color, val text: Color)

private val light = Palette(
    page = Color(0xFFF3F6FA),
    surface = Color(0xFFFFFFFF),
    subtle = Color(0xFFE8EDF3),
    text = Color(0xFF242424),
    muted = Color(0xFF525252),
    border = Color(0xFFD1D1D1),
    controlBorder = Color(0xFF737373),
    accent = Color(0xFF005A9E),
    onAccent = Color(0xFFFFFFFF),
    warning = Tint(Color(0xFFFFF8E1), Color(0xFFE0C060), Color(0xFF242424)),
    error = Tint(Color(0xFFFDF0F0), Color(0xFFE3A5A8), Color(0xFFA4262C)),
    topGlow = Color(0xFFDFE9F5),
    bottomGlow = Color(0xFFE8E1F2),
)

private val dark = Palette(
    page = Color(0xFF111820),
    surface = Color(0xFF1E2833),
    subtle = Color(0xFF303F50),
    text = Color(0xFFF3F6FA),
    muted = Color(0xFFC4CFDB),
    border = Color(0xFF506176),
    controlBorder = Color(0xFF91A3B7),
    accent = Color(0xFF91CEFF),
    onAccent = Color(0xFF102237),
    warning = Tint(Color(0xFF392E16), Color(0xFFAB8738), Color(0xFFF3F6FA)),
    error = Tint(Color(0xFF421F28), Color(0xFFBC7279), Color(0xFFFFB4AB)),
    topGlow = Color(0xFF1C3045),
    bottomGlow = Color(0xFF292439),
)

private val LocalPalette = staticCompositionLocalOf { light }

val palette: Palette
    @Composable
    @ReadOnlyComposable
    get() = LocalPalette.current

private val typography = Typography().run {
    val body = bodyLarge.copy(fontSize = 16.sp, lineHeight = 1.5.em, letterSpacing = 0.sp)
    copy(bodyLarge = body, labelLarge = body.copy(fontWeight = FontWeight.SemiBold))
}

/** Looks like the website, in the light or dark colors that the phone is set to. */
@Composable
fun GallebTheme(appearance: Appearance = Appearance.System, content: @Composable () -> Unit) {
    val isDark = appearance.isDark(isSystemInDarkTheme())
    val colors = if (isDark) dark else light
    val activity = LocalActivity.current as? ComponentActivity
    SideEffect {
        activity?.enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT) { isDark },
            navigationBarStyle = SystemBarStyle.auto(0xE6FFFFFF.toInt(), 0x801B1B1B.toInt()) { isDark },
        )
    }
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
            surfaceContainerHigh = colors.surface,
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

/** The page color with two soft glows. */
@Composable
fun Modifier.pageBackground(): Modifier {
    val colors = palette
    return drawBehind {
        drawRect(colors.page)
        drawGlow(colors.bottomGlow, position = 0.85f, radius = 480.dp.toPx())
        drawGlow(colors.topGlow, position = 0.15f, radius = 512.dp.toPx())
    }
}

private fun DrawScope.drawGlow(color: Color, position: Float, radius: Float) = drawRect(
    Brush.radialGradient(
        colors = listOf(color, color.copy(alpha = 0f)),
        center = Offset(size.width * position, size.height * position),
        radius = radius,
    ),
)
