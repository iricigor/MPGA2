package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GallerySource
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.Problem

/**
 * @property isAvailable false until the gallery service tells that it has favorites.
 * @property chosen what the user chose for photos, until the gallery service has it.
 * @property problem why the last choice was not kept.
 */
data class FavoritesState(
    val isAvailable: Boolean = false,
    val chosen: Map<String, Boolean> = emptyMap(),
    val problem: Problem? = null,
) {
    /** Null when the gallery service has no favorites. */
    fun isFavorite(photo: Photo): Boolean? = photo.isFavorite?.let { chosen[photo.id] ?: it }
}

/**
 * The star of one photo.
 *
 * @property onChange is null until it is known whether the user marked the photo.
 */
class FavoriteMark(val isOn: Boolean, val onChange: ((Boolean) -> Unit)?)

/** The private favorites of the user, in all albums. */
class FavoritesController(private val scope: CoroutineScope, private val api: GallerySource) {
    private val _state = MutableStateFlow(FavoritesState())
    val state: StateFlow<FavoritesState> = _state.asStateFlow()

    val list = Loader(scope) { api.favorites() }
    private val details = mutableMapOf<String, Loader<PhotoDetails>>()

    fun permit(isAvailable: Boolean) = _state.update { it.copy(isAvailable = isAvailable) }

    fun forgetProblem() = _state.update { it.copy(problem = null) }

    fun details(favorite: Favorite): Loader<PhotoDetails> = details.getOrPut(favorite.photo.id) {
        Loader(scope) { api.photoDetails(favorite.albumId, favorite.photo.id) }
    }

    /** Forgets the photos that lost their star, which [list] keeps for the photo viewer. */
    fun dropRemoved() {
        val isStarred = { favorite: Favorite -> favorite.photo.isFavorite == true }
        if (list.state.value.data?.all(isStarred) == false) list.update { it.filter(isStarred) }
    }

    /** The star changes at once, and changes back when the gallery service refuses. */
    fun mark(albumId: String, photo: Photo, isFavorite: Boolean, onDone: () -> Unit = {}) {
        if (photo.id in _state.value.chosen) return
        _state.update { it.copy(chosen = it.chosen + (photo.id to isFavorite), problem = null) }
        scope.launch {
            val problem = try {
                api.setFavorite(albumId, photo.id, isFavorite)
                list.update { favorites ->
                    favorites.map { if (it.photo.id == photo.id) it.copy(photo = it.photo.copy(isFavorite = isFavorite)) else it }
                }
                onDone()
                null
            } catch (e: GalleryException) {
                e.problem
            }
            _state.update { it.copy(chosen = it.chosen - photo.id, problem = problem) }
        }
    }
}
