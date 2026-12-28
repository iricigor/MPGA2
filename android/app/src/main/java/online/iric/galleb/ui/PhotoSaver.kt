package online.iric.galleb.ui

import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.ZipTarget

/**
 * A photo that becomes a file.
 *
 * @property savedAs the name of the complete file.
 * @property problem why the photo did not arrive.
 * @property isUnwritten whether there was no room for the file.
 */
data class PhotoSaving(
    val image: PhotoImage, val savedAs: String? = null, val problem: Problem? = null, val isUnwritten: Boolean = false,
) {
    val isRunning: Boolean get() = savedAs == null && problem == null && !isUnwritten
}

/** Saves one photo at a time as a file. That goes on while the user looks at other photos. */
class PhotoSaver(
    private val scope: CoroutineScope,
    private val photos: PhotoReader,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val _state = MutableStateFlow<PhotoSaving?>(null)
    val state = _state.asStateFlow()

    fun start(image: PhotoImage, target: ZipTarget) {
        val saving = PhotoSaving(image)
        _state.value = saving
        scope.launch {
            val ended = withContext(dispatcher) { save(saving, target) }
            _state.compareAndSet(saving, ended)
        }
    }

    private suspend fun save(saving: PhotoSaving, target: ZipTarget): PhotoSaving {
        var isComplete = false
        try {
            val bytes = try {
                photos.read(saving.image).use { it.readByteArray() }
            } catch (e: GalleryException) {
                return saving.copy(problem = e.problem)
            } catch (_: IOException) {
                return saving.copy(problem = Problem.Offline)
            }
            try {
                target.open().use { it.write(bytes) }
            } catch (_: IOException) {
                return saving.copy(isUnwritten = true)
            }
            isComplete = true
            target.keep()
            return saving.copy(savedAs = target.name())
        } finally {
            if (!isComplete) target.delete()
        }
    }
}
