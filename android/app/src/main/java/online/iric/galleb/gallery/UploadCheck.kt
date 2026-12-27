package online.iric.galleb.gallery

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface UploadCheckState {
    data object Idle : UploadCheckState

    data class Checking(val albumId: String) : UploadCheckState

    /** @property matches one per file, see [matchFiles]. */
    class Asking(
        val album: Album,
        val sources: List<UploadSource>,
        val files: List<ChosenFile>,
        val matches: List<Match?>,
    ) : UploadCheckState {
        val duplicates: List<Pair<String, Match>> =
            files.zip(matches).mapNotNull { (file, match) -> match?.let { file.name to it } }

        /** The photos of the recycle bin that may be restored instead. */
        val binned: List<KnownPhoto> =
            duplicates.mapNotNull { (it.second as? Match.Existing)?.photo }.filter { it.inBin }.distinct()
    }

    data object Restoring : UploadCheckState

    /** @property problems the names of the photos that were not restored, with the reasons. */
    data class Done(
        val albumId: String,
        val skipped: Int,
        val restored: List<String>,
        val problems: List<Pair<String, Problem>>,
    ) : UploadCheckState

    val isBusy: Boolean get() = this !is Idle && this !is Done
}

/** Points out identical files before they are uploaded. */
class UploadCheck(
    private val scope: CoroutineScope,
    private val api: GallerySource,
    private val upload: (Album, List<UploadSource>) -> Unit,
    private val restored: suspend (albumId: String) -> Unit,
) {
    private val _state = MutableStateFlow<UploadCheckState>(UploadCheckState.Idle)
    val state = _state.asStateFlow()
    private var running: Job? = null

    /** Uploads the files, or asks first when there are duplicates. */
    fun start(album: Album, sources: List<UploadSource>) {
        if (sources.isEmpty() || _state.value.isBusy) return
        _state.value = UploadCheckState.Checking(album.id)
        running = scope.launch {
            // One at a time, because each file is held in memory.
            val files = sources.map { it.digested() }
            val digests = files.map { it.digest }.filter { it.isNotEmpty() }
            val known = try {
                if (digests.isEmpty()) emptyList() else api.findPhotos(album.id, digests)
            } catch (_: GalleryException) {
                // A warning is not worth keeping the photos from the album.
                emptyList()
            }
            val matches = matchFiles(files, known)
            if (matches.any { it != null }) {
                _state.value = UploadCheckState.Asking(album, sources, files, matches)
            } else {
                _state.value = UploadCheckState.Idle
                upload(album, sources)
            }
        }
    }

    fun uploadAll() {
        val asked = _state.value as? UploadCheckState.Asking ?: return
        _state.value = UploadCheckState.Idle
        upload(asked.album, asked.sources)
    }

    /** @param restore brings identical photos back from the recycle bin. */
    fun skip(restore: Boolean) {
        val asked = _state.value as? UploadCheckState.Asking ?: return
        val wanted = asked.sources.filterIndexed { index, _ -> asked.matches[index] == null }
        val binned = if (restore) asked.binned else emptyList()
        val skipped = asked.duplicates.count { (it.second as? Match.Existing)?.photo !in binned }
        _state.value = UploadCheckState.Restoring
        running = scope.launch {
            val names = mutableListOf<String>()
            val problems = mutableListOf<Pair<String, Problem>>()
            binned.forEach { photo ->
                try {
                    api.restorePhoto(asked.album.id, photo.id)
                    names += photo.name
                } catch (e: GalleryException) {
                    problems += photo.name to e.problem
                }
            }
            _state.value = UploadCheckState.Done(asked.album.id, skipped, names, problems)
            if (wanted.isNotEmpty()) upload(asked.album, wanted)
            if (names.isNotEmpty()) restored(asked.album.id)
        }
    }

    /** Uploads nothing. */
    fun cancel() {
        running?.cancel()
        _state.value = UploadCheckState.Idle
    }

    /** Forgets how the last check ended. */
    fun dismiss() {
        if (_state.value is UploadCheckState.Done) _state.value = UploadCheckState.Idle
    }

    private suspend fun UploadSource.digested(): ChosenFile = try {
        val file = read()
        ChosenFile(file.name, withContext(Dispatchers.Default) { sha256(file.bytes) })
    } catch (_: GalleryException) {
        // The upload tells what is wrong with the file.
        ChosenFile(name, "")
    }
}
