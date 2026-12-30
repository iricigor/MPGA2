package online.iric.galleb.gallery

import kotlinx.serialization.Serializable
import online.iric.galleb.recognition.SwitchResult

/** @property on whether an Admin turned photo search on for this album. */
@Serializable
data class PhotoSearchRules(val on: Boolean = false)

/** How well a photo matches what the user looks for. */
enum class MatchStrength {
    Strong, Possible, Weak;

    companion object {
        /** Null when the gallery service does not tell it, or says something newer than this app. */
        fun of(name: String?): MatchStrength? = entries.find { it.name.lowercase() == name }
    }
}

/**
 * A part of the photos that may show what the user looks for, the best guess first. Weak matches come after all others.
 *
 * @property waiting how many photos cannot be found yet, because the gallery service still has to process them.
 * @property cursor continues with the next guesses, or null at the end.
 * @property understood how the gallery service reads a text that combines searches, or null for a plain text.
 * @property nextMatch how well the first photo after this step matches.
 */
class GuessStep(
    val photos: List<Favorite>,
    val waiting: Int,
    val cursor: String?,
    val understood: String? = null,
    val nextMatch: MatchStrength? = null,
)

/** How many of the [total] photos of an album the gallery service has processed. */
@Serializable
data class PhotoSearchProgress(val total: Int, val done: Int, val failed: Int) {
    val waiting: Int get() = maxOf(0, total - done - failed)
}

/** Finds photos by what they show. The gallery service does all of it. Every failure is a [GalleryException]. */
interface PhotoGuesses {
    /**
     * Looks in the albums of the user that have photo search turned on.
     *
     * @param albumId looks only in this one of them, or in all of them when empty.
     * @param cursor continues after an earlier step with the same text and album.
     */
    suspend fun find(text: String, albumId: String = "", cursor: String? = null): GuessStep

    /** Turning it off deletes the search data of the album. */
    suspend fun switch(albumId: String, isOn: Boolean): SwitchResult

    suspend fun progress(albumId: String): PhotoSearchProgress
}
