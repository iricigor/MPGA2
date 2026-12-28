package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import online.iric.galleb.R

/** The licences that the face recognition models and the software that runs them come with. */
@Composable
fun LicensesLink(modifier: Modifier = Modifier) {
    var isOpen by rememberSaveable { mutableStateOf(false) }
    LinkButton(stringResource(R.string.licenses_open), { isOpen = true }, modifier)
    if (!isOpen) return
    val assets = LocalContext.current.assets
    val paragraphs by produceState(emptyList<String>(), assets) {
        value = withContext(Dispatchers.IO) {
            assets.open("third-party-notices.txt").bufferedReader().use { it.readText() }
                .replace("\r\n", "\n").split(Regex("\n{2,}")).filter(String::isNotBlank)
        }
    }
    AlertDialog(
        onDismissRequest = { isOpen = false },
        title = { Text(stringResource(R.string.licenses)) },
        text = {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(paragraphs) { Text(it.trim('\n'), fontSize = 13.sp) }
            }
        },
        confirmButton = { TextButton({ isOpen = false }) { Text(stringResource(R.string.close)) } },
    )
}
