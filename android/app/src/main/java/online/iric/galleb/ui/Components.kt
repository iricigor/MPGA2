package online.iric.galleb.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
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
fun AppIcon() {
    Image(painterResource(R.drawable.logo), contentDescription = null, modifier = Modifier.size(32.dp))
}

/** @param isTitle whether it names the whole page. */
@Composable
fun Heading(text: String, size: TextUnit, modifier: Modifier = Modifier, isTitle: Boolean = false) {
    Text(
        text,
        modifier.semantics { heading() },
        fontSize = size,
        fontWeight = FontWeight.Bold,
        letterSpacing = if (isTitle) (-0.035).em else 0.em,
        lineHeight = 1.12.em,
    )
}

@Composable
fun PageTitle(text: String) = Heading(text, 25.6.sp, Modifier.padding(top = 8.dp, bottom = 20.dp), isTitle = true)

@Composable
fun MutedText(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, color = palette.muted, fontSize = 14.4.sp)
}

@Composable
fun ActionButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, isPrimary: Boolean = false) =
    BorderedButton(text, onClick, modifier, isPrimary, sidePadding = 18.dp, FontWeight.SemiBold)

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
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.heightIn(min = 44.dp),
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = if (isPrimary) palette.accent else palette.surface,
            contentColor = if (isPrimary) palette.onAccent else palette.text,
        ),
        border = BorderStroke(1.dp, if (isPrimary) palette.accent else palette.controlBorder),
        contentPadding = PaddingValues(horizontal = sidePadding, vertical = 8.dp),
    ) {
        Text(text, fontWeight = weight, textAlign = TextAlign.Center)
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
    val surface = palette.surface
    val line = palette.controlBorder
    Text(
        text,
        Modifier
            .fillMaxWidth()
            .drawBehind { drawDashedBox(surface, line) }
            .padding(horizontal = 24.dp, vertical = 56.dp)
            .announced(),
        textAlign = TextAlign.Center,
    )
}

private fun DrawScope.drawDashedBox(surface: Color, line: Color) {
    val width = 1.dp.toPx()
    val radius = CornerRadius(16.dp.toPx())
    drawRoundRect(surface, cornerRadius = radius)
    drawRoundRect(
        line,
        topLeft = Offset(width / 2, width / 2),
        size = Size(size.width - width, size.height - width),
        cornerRadius = radius,
        style = Stroke(width, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4 * width, 3 * width))),
    )
}

/**
 * Fills its place with a photo, or tells why it cannot be shown.
 *
 * @param description null when the text next to the photo already describes it.
 * @param attempt tries a failed image again when it changes.
 */
@Composable
fun CroppedPhoto(image: PhotoImage, description: String?, images: ImageLoader, attempt: Int) {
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
        Box(Modifier.fillMaxSize().padding(8.dp), contentAlignment = Alignment.Center) {
            Text(
                problem,
                Modifier.semantics { contentDescription = spoken },
                color = palette.muted,
                fontSize = 14.4.sp,
                textAlign = TextAlign.Center,
            )
        }
    }
}
