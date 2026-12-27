package online.iric.galleb.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import online.iric.galleb.R
import online.iric.galleb.ui.theme.palette

/** Opens the demo, which needs no account and no internet connection. */
@Composable
fun DemoEntry(isEnabled: Boolean, onDemo: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Button(
            onClick = onDemo,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (isEnabled) 1f else 0.55f),
            enabled = isEnabled,
            shape = RoundedCornerShape(8.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = palette.accent,
                contentColor = palette.onAccent,
                disabledContainerColor = palette.accent,
                disabledContentColor = palette.onAccent,
            ),
        ) {
            Text(stringResource(R.string.demo_open), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(
            stringResource(R.string.demo_open_note),
            Modifier.padding(top = 6.dp),
            color = palette.muted,
            fontSize = 13.sp,
            textAlign = TextAlign.Center,
        )
    }
}
