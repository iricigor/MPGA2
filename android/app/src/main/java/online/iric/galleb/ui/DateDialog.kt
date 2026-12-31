package online.iric.galleb.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.AlbumDetails
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.isUncertain
import online.iric.galleb.gallery.partialDate
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.ui.theme.palette

/** The date that all [photos] share, without the time, unless it would only be a guess. */
fun sharedDate(photos: List<Photo>, album: AlbumDetails): String? {
    val dates = photos.map { photoDate(it, album) }
    return if (dates.any { it.isUncertain }) null else dates.map { it?.value?.take(10) }.distinct().singleOrNull()
}

/** Asks when [photos] were taken. A year alone is enough; the month and the day are optional. */
@Composable
fun DateDialog(
    model: AlbumViewModel,
    gallery: GalleryViewModel,
    album: Album,
    photos: List<Photo>,
    onClose: () -> Unit,
    onSaved: () -> Unit = {},
) {
    val details = album.details ?: return
    val parts = rememberSaveable { ArrayList(sharedDate(photos, details)?.split("-").orEmpty()) }
    var year by rememberSaveable { mutableStateOf(parts.getOrNull(0).orEmpty()) }
    var month by rememberSaveable { mutableStateOf(parts.getOrNull(1)?.toInt()) }
    var day by rememberSaveable { mutableStateOf(parts.getOrNull(2)?.toInt()) }
    var isWrong by rememberSaveable { mutableStateOf(false) }
    val state by model.mutations.state.collectAsStateWithLifecycle()
    LaunchedEffect(model) { model.mutations.clear() }
    fun save(date: String) = model.mutations.run(
        onSuccess = {
            gallery.onDatesChanged(album.id)
            onSaved()
            onClose()
        },
    ) {
        model.setPhotoDate(photos.map { it.id }, date)
        false
    }
    val notSure = Option<Int?>(null, stringResource(R.string.date_not_sure))
    val resources = LocalResources.current
    AlertDialog(
        onDismissRequest = { if (!state.busy) onClose() },
        title = { Text(pluralStringResource(R.plurals.date_question, photos.size, photos.size)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.date_advice))
                OutlinedTextField(
                    year,
                    {
                        year = it.filter(Char::isDigit).take(4)
                        isWrong = false
                    },
                    Modifier.fillMaxWidth(),
                    enabled = !state.busy,
                    label = { Text(stringResource(R.string.date_year)) },
                    isError = isWrong,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ChoiceField(
                        stringResource(R.string.date_month),
                        listOf(notSure) + (1..12).map { Option(it, resources.monthName(it)) },
                        month,
                        onSelect = {
                            month = it
                            if (it == null) day = null
                            isWrong = false
                        },
                        Modifier.weight(1.3f),
                        enabled = !state.busy,
                    )
                    ChoiceField(
                        stringResource(R.string.date_day),
                        listOf(notSure) + (1..31).map { Option(it, it.toString()) },
                        day,
                        onSelect = {
                            day = it
                            isWrong = false
                        },
                        Modifier.weight(1f),
                        enabled = !state.busy && month != null,
                    )
                }
                if (isWrong) Text(stringResource(R.string.date_wrong), Modifier.announced(), color = palette.error.text)
                MutationMessage(model.mutations)
                if (photos.any { it.date.isNotEmpty() }) {
                    TextButton(enabled = !state.busy, onClick = { save("") }) { Text(stringResource(R.string.date_automatic)) }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !state.busy,
                onClick = {
                    val date = partialDate(year, month, day)
                    if (date == null) isWrong = true else save(date)
                },
            ) { Text(stringResource(R.string.date_save)) }
        },
        dismissButton = { TextButton(enabled = !state.busy, onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}