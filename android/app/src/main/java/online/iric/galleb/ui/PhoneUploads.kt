package online.iric.galleb.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.UploadStage
import online.iric.galleb.gallery.phonePhoto
import online.iric.galleb.ui.theme.palette

@Composable
fun PhoneUploadButton(album: Album, gallery: GalleryViewModel) {
    val context = LocalContext.current
    var choosing by rememberSaveable { mutableStateOf(false) }
    var location by rememberSaveable { mutableStateOf(false) }
    var denied by rememberSaveable { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        gallery.uploads.enqueue(album, uris.map { phonePhoto(context.contentResolver, it, location) })
    }
    fun pick() = picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) { denied = false; choosing = false; pick() } else denied = true
    }
    val add = stringResource(if (gallery.isDemo) R.string.demo_add_photos else R.string.upload_photos)
    ActionButton(add, { choosing = true; denied = false }, isPrimary = true)
    if (choosing) AlertDialog(
        onDismissRequest = { choosing = false },
        title = { Text(add) },
        text = {
            Column {
                Text(stringResource(if (gallery.isDemo) R.string.demo_upload_notice else R.string.upload_notice))
                if (Build.VERSION.SDK_INT >= 29) Row {
                    Checkbox(location, { location = it })
                    Text(stringResource(R.string.upload_gps))
                }
                if (denied) Text(stringResource(R.string.upload_gps_denied), color = palette.error.text)
            }
        },
        confirmButton = {
            Button(onClick = {
                if (location && Build.VERSION.SDK_INT >= 29 &&
                    context.checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) != PackageManager.PERMISSION_GRANTED
                ) permission.launch(Manifest.permission.ACCESS_MEDIA_LOCATION)
                else { choosing = false; pick() }
            }) { Text(stringResource(R.string.choose_photos)) }
        },
        dismissButton = { TextButton(onClick = { choosing = false }) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
fun UploadHistory(gallery: GalleryViewModel) {
    val items by gallery.uploads.items.collectAsStateWithLifecycle()
    if (items.isEmpty()) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    val failed = items.count { it.stage == UploadStage.Failed }
    val succeeded = items.count { it.stage == UploadStage.Succeeded }
    TextButton(onClick = { expanded = !expanded }) {
        val totals = if (gallery.isDemo) R.string.demo_upload_totals else R.string.upload_totals
        Text(stringResource(totals, items.size, succeeded, failed), Modifier.announced())
    }
    if (expanded) AlertDialog(
        onDismissRequest = { expanded = false },
        title = { Text(stringResource(if (gallery.isDemo) R.string.demo_add_photos else R.string.upload_photos)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items.forEach { item ->
                    Column {
                        Text("${item.albumTitle}: ${item.name}")
                        val status = when (item.stage) {
                            UploadStage.Queued -> stringResource(R.string.upload_queued)
                            UploadStage.Reading -> stringResource(R.string.upload_reading)
                            UploadStage.Uploading ->
                                if (gallery.isDemo) stringResource(R.string.demo_upload_progress)
                                else stringResource(R.string.upload_progress, item.percent, item.attempt)
                            UploadStage.Processing ->
                                stringResource(if (gallery.isDemo) R.string.demo_upload_progress else R.string.upload_processing)
                            UploadStage.Succeeded ->
                                stringResource(if (gallery.isDemo) R.string.demo_upload_succeeded else R.string.upload_succeeded)
                            UploadStage.Failed -> item.problem?.text().orEmpty()
                        }
                        Text(status, Modifier.announced())
                        if (item.canRetry) TextButton(onClick = { gallery.uploads.retry(item.id) }) { Text(stringResource(R.string.retry)) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { expanded = false }) { Text(stringResource(R.string.close)) } },
    )
}
