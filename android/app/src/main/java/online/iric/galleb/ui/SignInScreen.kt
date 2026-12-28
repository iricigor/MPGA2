package online.iric.galleb.ui

import android.widget.Toast
import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.Provider
import online.iric.galleb.auth.SessionState
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.WEBSITE
import online.iric.galleb.ui.theme.palette
import online.iric.galleb.ui.theme.AppearanceToggle

private const val SUPPORT = "https://groups.google.com/g/iric-apps-support"

/**
 * The start page of the website.
 *
 * @param link opens once the user is signed in.
 */
@Composable
fun SignInScreen(
    session: SessionState,
    link: GalleryLink?,
    onSignIn: (Provider) -> Unit,
    onRetry: () -> Unit,
    onDemo: () -> Unit,
) {
    val sides = WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
    val bottom = WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom).asPaddingValues().calculateBottomPadding()
    BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(sides)) {
        val isShort = maxHeight - bottom <= 700.dp
        val margin = if (isShort) 8.dp else 16.dp
        val shape = RoundedCornerShape(18.dp)
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(bottom = bottom)
                .padding(if (isShort) 8.dp else 12.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(
                Modifier
                    .widthIn(max = 480.dp)
                    .fillMaxWidth()
                    .dropShadow(shape, Shadow(radius = 40.dp, Color(0xFF2C3E50), offset = DpOffset(0.dp, 16.dp), alpha = 0.12f))
                    .dropShadow(shape, Shadow(radius = 4.dp, Color.Black, offset = DpOffset(0.dp, 2.dp), alpha = 0.06f))
                    .background(palette.surface, shape)
                    .border(1.dp, palette.border, shape)
                    .padding(margin),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AppIcon()
                    Heading(stringResource(R.string.start_title), 32.sp, isTitle = true)
                }
                Introduction(isShort)
                SignInSection(session, link, onSignIn, onRetry, onDemo, Modifier.padding(top = margin))
                WebLinks(Modifier.padding(top = margin))
            }
        }
    }
}

@Composable
private fun Introduction(isShort: Boolean) {
    LabelledIntroduction(stringResource(R.string.start_demo_label), stringResource(R.string.start_demo), isShort)
    LabelledIntroduction(stringResource(R.string.start_signed_in_label), stringResource(R.string.start_signed_in), isShort)
    IntroductionText(AnnotatedString(stringResource(R.string.start_members_only)), size = 14.sp, width = 274.dp)
    if (!isShort) {
        Image(
            painterResource(R.drawable.gallery_window),
            contentDescription = stringResource(R.string.start_illustration),
            modifier = Modifier.padding(top = 12.dp).width(144.dp),
        )
    }
}

@Composable
private fun LabelledIntroduction(label: String, text: String, isShort: Boolean) {
    IntroductionText(
        buildAnnotatedString {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(label) }
            append(" $text")
        },
        size = if (isShort) 14.sp else 15.sp,
        width = 292.dp,
    )
}

@Composable
private fun IntroductionText(text: AnnotatedString, size: TextUnit, width: Dp) {
    Text(
        text,
        Modifier.padding(top = 8.dp).widthIn(max = width),
        color = palette.muted,
        fontSize = size,
        lineHeight = 1.35.em,
        textAlign = TextAlign.Center,
    )
}

@Composable
private fun SignInSection(
    session: SessionState,
    link: GalleryLink?,
    onSignIn: (Provider) -> Unit,
    onRetry: () -> Unit,
    onDemo: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val isUnavailable = session.status == AuthStatus.Unavailable
    val isReady = session.status == AuthStatus.SignedOut && session.progress == null
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        session.progress?.let { progress ->
            val text = when (progress) {
                SessionState.Progress.SigningIn -> R.string.completing_sign_in
                SessionState.Progress.SigningOut -> R.string.logging_out
            }
            Text(stringResource(text), Modifier.padding(bottom = 12.dp).announced(), color = palette.muted)
        }
        Heading(stringResource(R.string.start_heading), 20.sp)
        if (link != null) LinkNote(link, Modifier.padding(top = 12.dp))
        DemoEntry(isEnabled = session.progress == null, onDemo, Modifier.padding(top = 12.dp))
        ProviderButton(
            R.drawable.logo_microsoft,
            stringResource(R.string.sign_in_microsoft),
            isReady,
            onClick = { onSignIn(Provider.Microsoft) },
            modifier = Modifier.padding(top = 12.dp),
        )
        ProviderButton(
            R.drawable.logo_google,
            stringResource(R.string.sign_in_google),
            isReady,
            onClick = { onSignIn(Provider.Google) },
            modifier = Modifier.padding(top = 8.dp),
        )
        val problem = if (isUnavailable) stringResource(R.string.sign_in_unavailable) else session.notice?.text()
        if (problem != null && session.progress == null) {
            MessageBox(problem, palette.error, Modifier.padding(top = 12.dp).announced())
            if (isUnavailable) ActionButton(stringResource(R.string.retry), onRetry, Modifier.padding(top = 8.dp))
        }
    }
}

@Composable
private fun ProviderButton(
    @DrawableRes logo: Int,
    text: String,
    isEnabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (isEnabled) 1f else 0.55f),
        enabled = isEnabled,
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = palette.surface,
            contentColor = palette.text,
            disabledContainerColor = palette.surface,
            disabledContentColor = palette.text,
        ),
        border = BorderStroke(1.dp, palette.controlBorder),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 11.dp),
    ) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            Image(painterResource(logo), contentDescription = null, Modifier.align(Alignment.CenterStart).size(20.dp))
            Text(text, Modifier.padding(horizontal = 28.dp), fontSize = 15.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun WebLinks(modifier: Modifier = Modifier) {
    FlowRow(
        modifier,
        horizontalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        WebLink(stringResource(R.string.privacy_policy), "$WEBSITE/privacy")
        WebLink(stringResource(R.string.terms_of_service), "$WEBSITE/terms")
        WebLink(stringResource(R.string.support), SUPPORT)
        AppearanceToggle()
    }
}

@Composable
internal fun WebLink(text: String, address: String) {
    val browser = LocalUriHandler.current
    val context = LocalContext.current
    val noApp = stringResource(R.string.no_link_app)
    Box(
        Modifier
            .clickable {
                try {
                    browser.openUri(address)
                } catch (_: IllegalArgumentException) {
                    Toast.makeText(context, noApp, Toast.LENGTH_SHORT).show()
                }
            }
            .heightIn(min = 44.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = palette.accent, textDecoration = TextDecoration.Underline)
    }
}
