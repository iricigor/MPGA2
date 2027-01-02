package online.iric.galleb.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.hasMediaLocation
import online.iric.galleb.gallery.phonePhoto
import online.iric.galleb.ui.theme.palette

internal enum class PhotoSelection { Photos, RequestPermission, Originals, Denied }

internal fun photoSelection(requestGps: Boolean, granted: Boolean, afterRequest: Boolean = false) = when {
    !requestGps -> PhotoSelection.Photos
    granted -> PhotoSelection.Originals
    afterRequest -> PhotoSelection.Denied
    else -> PhotoSelection.RequestPermission
}

private class OriginalPhotoPicker : ActivityResultContracts.PickMultipleVisualMedia() {
    override fun createIntent(context: Context, input: PickVisualMediaRequest): Intent =
        super.createIntent(context, input).apply {
            // Supported from Android 37.1 and Android 13 with SDK extension 23; older pickers ignore it.
            putExtra(MediaStore.EXTRA_REQUEST_LOCATION_METADATA_ACCESS, true)
        }
}

@Composable
fun PhoneUploadButton(album: Album, gallery: GalleryViewModel) {
    val context = LocalContext.current
    PhoneUploadPicker(gallery.isDemo) { uris, location ->
        gallery.uploads.enqueue(album, uris.map { phonePhoto(context, it, location) })
    }
}

@Composable
internal fun PhoneUploadPicker(isDemo: Boolean, selected: (List<Uri>, Boolean) -> Unit) {
    val context = LocalContext.current
    var choosing by rememberSaveable { mutableStateOf(false) }
    var location by rememberSaveable { mutableStateOf(false) }
    var denied by rememberSaveable { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        selected(uris, false)
    }
    val originals = rememberLauncherForActivityResult(OriginalPhotoPicker()) { uris ->
        selected(uris, true)
    }
    fun pickOriginals() {
        choosing = false
        originals.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        denied = photoSelection(true, granted, afterRequest = true) == PhotoSelection.Denied
        if (!denied) pickOriginals()
    }
    val add = stringResource(R.string.add_photos)
    ActionButton(add, { choosing = true; denied = false }, isPrimary = true)
    if (choosing) AlertDialog(
        onDismissRequest = { choosing = false },
        title = { Text(add) },
        text = {
            Column {
                Text(stringResource(if (isDemo) R.string.demo_upload_notice else R.string.upload_notice))
                if (Build.VERSION.SDK_INT >= 29) Row {
                    Checkbox(location, { location = it; denied = false })
                    Text(stringResource(R.string.upload_gps))
                }
                if (denied) {
                    Text(stringResource(R.string.upload_gps_denied), color = palette.error.text)
                    TextButton(onClick = {
                        location = false
                        denied = false
                        choosing = false
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }) { Text(stringResource(R.string.upload_without_gps)) }
                }
            }
        },
        confirmButton = {
            Button(onClick = {
                val gps = location && Build.VERSION.SDK_INT >= 29
                when (photoSelection(gps, gps && hasMediaLocation(context))) {
                    PhotoSelection.RequestPermission -> permission.launch(Manifest.permission.ACCESS_MEDIA_LOCATION)
                    PhotoSelection.Originals -> pickOriginals()
                    PhotoSelection.Denied -> denied = true
                    PhotoSelection.Photos -> {
                        choosing = false
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }
                }
            }) { Text(stringResource(R.string.choose_photos)) }
        },
        dismissButton = { TextButton(onClick = { choosing = false }) { Text(stringResource(R.string.cancel)) } },
    )
}
