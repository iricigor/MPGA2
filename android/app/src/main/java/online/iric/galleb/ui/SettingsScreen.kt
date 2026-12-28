package online.iric.galleb.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.ui.theme.Accent
import online.iric.galleb.ui.theme.Appearance
import online.iric.galleb.ui.theme.LocalAppearance
import online.iric.galleb.ui.theme.palette

/** Every lasting choice in one place. Choices about a single view, such as its order, stay with that view. */
@Composable
fun SettingsScreen(gallery: GalleryViewModel, header: Header, onStorage: () -> Unit, onBack: () -> Unit) {
    val storage by gallery.storage.state.collectAsStateWithLifecycle()
    val views = gallery.views
    GalleryPage(
        onRefresh = gallery.albums::refresh,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.return_to_gallery), onBack)
            PageTitle(stringResource(R.string.settings_title))
            MutedText(stringResource(R.string.settings_scope))
            LocalAppearance.current?.let { appearance ->
                Group(R.string.settings_theme) {
                    Choices(
                        listOf(Appearance.Light to R.string.theme_light, Appearance.Dark to R.string.theme_dark),
                        appearance.selected,
                        appearance::select,
                    )
                }
                Group(R.string.settings_accent) { Accents(appearance.accent, appearance::selectAccent) }
            }
            Group(R.string.settings_dates) {
                Choices(
                    listOf(
                        DateStyle.European to R.string.dates_european,
                        DateStyle.Iso to R.string.dates_iso,
                        DateStyle.Phone to R.string.dates_phone,
                    ),
                    views.dates,
                ) { views.dates = it }
                MutedText(stringResource(R.string.dates_note))
            }
            Group(R.string.settings_greeting) {
                Choices(
                    listOf(
                        GreetingChoice.Varied to R.string.greeting_varied,
                        GreetingChoice.Hello to R.string.greeting_hello,
                        GreetingChoice.WelcomeBack to R.string.greeting_welcome_back,
                        GreetingChoice.Off to R.string.greeting_off,
                    ),
                    views.greeting,
                ) { views.greeting = it }
            }
            OnThisDaySetting(gallery)
            UploaderSettings(views)
            if (storage.allowed) {
                Group(R.string.storage_title) { ActionButton(stringResource(R.string.settings_storage), onStorage) }
            }
            UpdateSection()
            LicensesLink(Modifier.padding(top = 20.dp))
        },
    )
}

@Composable
private fun Group(@StringRes title: Int, content: @Composable ColumnScope.() -> Unit) {
    Heading(stringResource(title), 20.sp, Modifier.padding(top = 28.dp, bottom = 8.dp))
    Column(Modifier.fillMaxWidth(), content = content)
}

@Composable
private fun <T> Choices(options: List<Pair<T, Int>>, selected: T, onSelect: (T) -> Unit) {
    Column(Modifier.fillMaxWidth().selectableGroup()) {
        for ((value, label) in options) {
            val isSelected = value == selected
            SettingRow(
                stringResource(label),
                Modifier.selectable(isSelected, role = Role.RadioButton) { onSelect(value) },
            ) { RadioButton(isSelected, onClick = null) }
        }
    }
}

@Composable
private fun Accents(selected: Accent, onSelect: (Accent) -> Unit) {
    FlowRow(Modifier.selectableGroup()) {
        for (accent in Accent.entries) {
            val isSelected = accent == selected
            val name = stringResource(accent.label)
            Box(
                Modifier
                    .size(52.dp)
                    .border(2.dp, if (isSelected) palette.text else Color.Transparent, CircleShape)
                    .selectable(isSelected, role = Role.RadioButton) { onSelect(accent) }
                    .semantics { contentDescription = name },
                Alignment.Center,
            ) { Box(Modifier.size(36.dp).background(accent.color(palette.isDark), RoundedCornerShape(18.dp))) }
        }
    }
}
