package online.iric.galleb.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import coil3.compose.AsyncImage
import online.iric.galleb.R
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.ui.theme.Tint
import online.iric.galleb.ui.theme.palette

/** Lets screen readers announce the text when it appears or changes. */
fun Modifier.announced(): Modifier = semantics { liveRegion = LiveRegionMode.Polite }

@Composable
fun AppIcon(size: Dp = 32.dp) {
    Image(painterResource(R.drawable.logo), contentDescription = null, modifier = Modifier.size(size))
}

/** @param isTitle whether it names the whole page. */
@Composable
fun Heading(
    text: String,
    size: TextUnit,
    modifier: Modifier = Modifier,
    isTitle: Boolean = false,
    color: Color = Color.Unspecified,
) {
    Text(
        text,
        modifier.semantics { heading() },
        color = color,
        fontSize = size,
        fontWeight = FontWeight.Bold,
        letterSpacing = if (isTitle) (-0.035).em else 0.em,
        lineHeight = 1.12.em,
    )
}

@Composable
fun PageTitle(text: String, modifier: Modifier = Modifier.padding(top = 8.dp, bottom = 20.dp)) =
    Heading(text, 25.6.sp, modifier, isTitle = true)

@Composable
fun MutedText(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, color = palette.muted, fontSize = 14.4.sp)
}

@Composable
fun ActionButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    isPrimary: Boolean = false,
    enabled: Boolean = true,
    @DrawableRes icon: Int? = null,
    sidePadding: Dp = 18.dp,
) = BorderedButton(text, onClick, modifier, isPrimary, sidePadding, FontWeight.SemiBold, enabled, icon)

/** The lighter button of the photo viewer. */
@Composable
fun ToolButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) =
    BorderedButton(text, onClick, modifier, isPrimary = false, sidePadding = 14.dp, FontWeight.Normal)

@Composable
private fun BorderedButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier,
    isPrimary: Boolean,
    sidePadding: Dp,
    weight: FontWeight,
    enabled: Boolean = true,
    @DrawableRes icon: Int? = null,
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 44.dp),
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = if (isPrimary) palette.accent else palette.surface,
            contentColor = if (isPrimary) palette.onAccent else palette.text,
        ),
        border = BorderStroke(1.dp, if (isPrimary) palette.accent else palette.controlBorder),
        contentPadding = PaddingValues(horizontal = sidePadding, vertical = 8.dp),
    ) {
        if (icon != null) {
            AppSymbol(icon, size = 20.dp)
            Spacer(Modifier.width(8.dp))
        }
        Text(text, fontWeight = weight, textAlign = TextAlign.Center)
    }
}

/** A button without a frame, for a row of tools. */
@Composable
fun QuietButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    TextButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 48.dp),
        enabled = enabled,
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = palette.accent),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(text)
    }
}

/** A button that looks like a link. Its text lines up with the text around it. */
@Composable
fun LinkButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    TextButton(
        onClick = onClick,
        modifier = modifier.offset(x = (-12).dp).heightIn(min = 44.dp),
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.textButtonColors(contentColor = palette.accent),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(text, fontWeight = FontWeight.Normal)
    }
}

@Composable
fun MessageBox(text: String, tint: Tint, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(8.dp)
    Text(
        text,
        modifier
            .fillMaxWidth()
            .background(tint.background, shape)
            .border(1.dp, tint.border, shape)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        color = tint.text,
        fontSize = 14.4.sp,
    )
}

/** Stands where the albums or photos would be. */
@Composable
fun EmptyBox(text: String) {
    Text(
        text,
        Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 56.dp).announced(),
        color = palette.muted,
        textAlign = TextAlign.Center,
    )
}

/** Tells why a page is empty, and what to do about it. */
@Composable
fun EmptyState(text: String, title: String? = null, action: @Composable () -> Unit = {}) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 56.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (title != null) Heading(title, 20.sp)
        Text(text, Modifier.widthIn(max = 420.dp).announced(), color = palette.muted, textAlign = TextAlign.Center)
        action()
    }
}

/** An icon of the app, in the color of the text around it. */
@Composable
fun AppSymbol(@DrawableRes icon: Int, description: String? = null, size: Dp = 24.dp) =
    Icon(painterResource(icon), description, Modifier.size(size))

@Composable
fun IconAction(
    @DrawableRes icon: Int,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    IconButton(onClick, modifier.size(48.dp), enabled) { AppSymbol(icon, description) }
}

/**
 * @param label is shown until the user writes something.
 * @param onSearch is called by the search key of the keyboard.
 */
@Composable
fun SearchField(
    query: String,
    onChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    onSearch: (() -> Unit)? = null,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        query,
        onChange,
        modifier.heightIn(min = 48.dp).semantics { contentDescription = label },
        textStyle = LocalTextStyle.current.copy(color = palette.text, fontSize = 16.sp),
        singleLine = true,
        cursorBrush = SolidColor(palette.accent),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(
            onSearch = {
                keyboard?.hide()
                onSearch?.invoke()
            },
        ),
    ) { field ->
        Row(
            Modifier.background(palette.surface, shape).border(1.dp, palette.controlBorder, shape).padding(start = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CompositionLocalProvider(LocalContentColor provides palette.muted) { AppSymbol(R.drawable.search, size = 20.dp) }
            Box(Modifier.weight(1f).padding(horizontal = 8.dp), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) {
                    Text(label, Modifier.clearAndSetSemantics { }, color = palette.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                field()
            }
            if (query.isNotEmpty()) IconAction(R.drawable.close, stringResource(R.string.clear_search), { onChange("") })
        }
    }
}

/** Looks like a [SearchField], and opens the page that has one. */
@Composable
fun SearchOpener(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .background(palette.surface)
            .border(1.dp, palette.controlBorder, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides palette.muted) {
            AppSymbol(R.drawable.search, size = 20.dp)
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

class Option<T>(val value: T, val label: String, @param:DrawableRes val icon: Int? = null)

/** Offers all [options] side by side. Those with an icon show only that. */
@Composable
fun <T> Segments(options: List<Option<T>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.clip(RoundedCornerShape(8.dp)).background(palette.subtle).selectableGroup()) {
        options.forEach { option ->
            val isSelected = option.value == selected
            Box(
                Modifier.selectable(isSelected, role = Role.RadioButton) { onSelect(option.value) }.padding(3.dp),
            ) {
                Box(
                    Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(if (isSelected) palette.surface else Color.Transparent)
                        .defaultMinSize(minWidth = 42.dp, minHeight = 42.dp)
                        .padding(horizontal = if (option.icon == null) 12.dp else 0.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    if (option.icon == null) {
                        Text(option.label, fontSize = 14.4.sp, fontWeight = if (isSelected) FontWeight.SemiBold else null)
                    } else {
                        AppSymbol(option.icon, option.label, 20.dp)
                    }
                }
            }
        }
    }
}

/**
 * Opens a small sheet below itself.
 *
 * @param description tells more than the [text], for a button that needs what is next to it.
 */
@Composable
fun MenuButton(
    text: String,
    modifier: Modifier = Modifier,
    description: String? = null,
    enabled: Boolean = true,
    content: @Composable ColumnScope.(close: () -> Unit) -> Unit,
) {
    var isOpen by remember { mutableStateOf(false) }
    Box(modifier) {
        TextButton(
            onClick = { isOpen = true },
            modifier = Modifier.heightIn(min = 48.dp).semantics { if (description != null) contentDescription = description },
            enabled = enabled,
            shape = RoundedCornerShape(8.dp),
            colors = ButtonDefaults.textButtonColors(contentColor = palette.text),
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
        ) {
            Text(text, fontWeight = FontWeight.Normal)
            Spacer(Modifier.width(4.dp))
            AppSymbol(R.drawable.chevron_down, size = 18.dp)
        }
        DropdownMenu(isOpen, { isOpen = false }, containerColor = palette.surface) { content { isOpen = false } }
    }
}

/** @param selected is marked in the list, when it is one of the [options]. */
@Composable
fun <T> Dropdown(
    text: String,
    options: List<Option<T>>,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    selected: T? = null,
    description: String? = null,
    enabled: Boolean = true,
) = MenuButton(text, modifier, description, enabled) { close ->
    options.forEach { option ->
        val isSelected = selected != null && option.value == selected
        DropdownMenuItem(
            text = { Text(option.label) },
            onClick = {
                close()
                onSelect(option.value)
            },
            modifier = Modifier.semantics { this.selected = isSelected },
            trailingIcon = if (isSelected) ({ AppSymbol(R.drawable.check, size = 20.dp) }) else null,
        )
    }
}

/** A form field that takes one of the [options]. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> ChoiceField(
    label: String,
    options: List<Option<T>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    var isOpen by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(isOpen, { isOpen = it && enabled }, modifier) {
        OutlinedTextField(
            value = options.find { it.value == selected }?.label.orEmpty(),
            onValueChange = {},
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable, enabled),
            enabled = enabled,
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(isOpen) },
            singleLine = true,
        )
        ExposedDropdownMenu(isOpen, { isOpen = false }, containerColor = palette.surface) {
            options.forEach { option ->
                DropdownMenuItem(
                    text = { Text(option.label) },
                    onClick = {
                        isOpen = false
                        onSelect(option.value)
                    },
                    contentPadding = ExposedDropdownMenuDefaults.ItemContentPadding,
                )
            }
        }
    }
}

/**
 * Fills its place with a photo, or tells why it cannot be shown.
 *
 * @param description null when the text next to the photo already describes it.
 * @param attempt tries a failed image again when it changes.
 * @param isSmall whether there is little space for a problem.
 */
@Composable
fun CroppedPhoto(
    image: PhotoImage,
    description: String?,
    images: ImageLoader,
    attempt: Any,
    isSmall: Boolean = false,
) {
    var failure by remember(image, attempt) { mutableStateOf<Throwable?>(null) }
    val cause = failure
    if (cause == null) {
        AsyncImage(
            model = image,
            contentDescription = description,
            imageLoader = images,
            modifier = Modifier.fillMaxSize(),
            onError = { failure = it.result.throwable },
            contentScale = ContentScale.Crop,
        )
    } else {
        val problem = imageProblem(cause)
        val spoken = if (description == null) problem else stringResource(R.string.photo_problem, description, problem)
        Box(Modifier.fillMaxSize().padding(if (isSmall) 4.dp else 8.dp), contentAlignment = Alignment.Center) {
            Text(
                problem,
                Modifier.semantics { contentDescription = spoken },
                color = palette.muted,
                fontSize = if (isSmall) 11.sp else 14.4.sp,
                lineHeight = 1.3.em,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** A small photo next to its name. It stays empty when the photo cannot be shown. */
@Composable
fun Thumbnail(image: PhotoImage?, images: ImageLoader, modifier: Modifier = Modifier) {
    Box(modifier.background(palette.subtle)) {
        if (image != null) {
            AsyncImage(image, contentDescription = null, images, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}
