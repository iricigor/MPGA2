package online.iric.galleb.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PersonName
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.NamingResult

/**
 * What became of the user's answer for some faces.
 *
 * @property isNamed whether the faces are [name], or are not.
 * @property skipped the number of other faces by the reason, which is one of the constants in [FaceRecognition].
 * @property notConnected why the person was not connected with the one of another album, if the user wanted that.
 */
class FaceAnswer(
    val isNamed: Boolean, val name: String, val done: Int, val skipped: Map<String, Int>, val notConnected: Problem? = null,
)

/**
 * The faces of an album that wait for a scan or for a name.
 *
 * @param onTurnedOff is called when an Admin turned recognition off meanwhile.
 * @param onChange gets the latest version of the album after somebody was named.
 * @param connect connects a person of this album with one of another album.
 */
@Stable
class RecognitionController(
    private val scope: CoroutineScope,
    private val api: FaceRecognition,
    private val albumId: String,
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
    onTurnedOff: () -> Unit = {},
    private val onChange: (Album) -> Unit,
    private val connect: suspend (personId: String, other: PersonPlace) -> Unit = { _, _ -> },
) {
    val known = KnownFaces(scope, api, albumId, dispatcher, onTurnedOff)

    /** The IDs of photos that this user may scan and nobody has scanned, or null while that is not known. */
    var pending by mutableStateOf<Set<String>?>(null)
        private set

    /** Whether the user may scan any photo, also one that is scanned already. Null if only the details of the photos tell it. */
    var canScan by mutableStateOf<Boolean?>(null)
        private set
    private var countingProblem by mutableStateOf<Problem?>(null)

    /** Why the faces or the [pending] photos could not be loaded. */
    val loadProblem: Problem? get() = known.problem ?: countingProblem

    /** The faces that the user is naming. */
    var review by mutableStateOf<FaceBundle?>(null)
        private set
    var isSaving by mutableStateOf(false)
        private set

    /** Why the last answer was not saved. */
    var problem by mutableStateOf<Problem?>(null)
        private set
    var answer by mutableStateOf<FaceAnswer?>(null)
        private set
    private var counting: Job? = null

    /** Asks the gallery for the newest state. */
    fun refresh() {
        known.load(isFresh = true)
        counting?.cancel()
        countingProblem = null
        counting = scope.launch {
            try {
                val scans = api.pending(albumId)
                canScan = scans.canScan
                pending = scans.photoIds.toSet()
            } catch (e: GalleryException) {
                pending = null
                countingProblem = e.problem
            }
        }
    }

    /** A scan is changing which photos are [pending]. */
    fun expectScan() {
        counting?.cancel()
        pending = null
    }

    fun forget() {
        counting?.cancel()
        countingProblem = null
        pending = null
        known.forget()
        review = null
        clear()
    }

    fun clear() {
        problem = null
        answer = null
    }

    fun open(faces: FaceBundle) {
        if (isSaving) return
        clear()
        review = faces
    }

    fun closeReview() {
        if (isSaving) return
        review = null
        problem = null
    }

    /**
     * Gives the faces a name.
     *
     * @param join the same human in another album, to connect them.
     */
    fun name(faces: List<OpenFace>, name: String, join: PersonPlace? = null) = save(isNamed = true, name, join) {
        api.name(albumId, name, faces.map(OpenFace::key)).also { result ->
            val person = result.person
            if (person != null) known.named(result.done, person)
        }
    }

    /** The faces are not this person, who may be one of another album, and will not be suggested to be again. */
    fun reject(faces: List<OpenFace>, person: PersonName) = save(isNamed = false, person.name) {
        val from = faces.first().from?.takeIf { it.id == person.id }
        api.reject(albumId, person.id, faces.map(OpenFace::key), from?.albumId).also { known.rejected(it.done, person.id) }
    }

    private fun save(isNamed: Boolean, name: String, join: PersonPlace? = null, request: suspend () -> NamingResult) {
        if (isSaving) return
        clear()
        isSaving = true
        scope.launch {
            try {
                val result = request()
                val person = result.person
                // The faces keep their name, even if the person can not be connected.
                val notConnected = if (join == null || person == null) null else try {
                    connect(person.id, join)
                    null
                } catch (e: GalleryException) {
                    e.problem
                }
                review = null
                // The album may already know the person in another spelling.
                answer = FaceAnswer(
                    isNamed, person?.name ?: name, result.done.size, result.skipped.groupingBy { it.reason }.eachCount(), notConnected,
                )
                onChange(result.album)
                // Somebody else has changed something.
                if (result.skipped.isNotEmpty()) known.load(isFresh = true)
            } catch (e: GalleryException) {
                problem = e.problem
                // Some of many faces may have their name already.
                known.load(isFresh = true)
            } finally {
                isSaving = false
            }
        }
    }
}

/**
 * Whether recognition has something to ask or to do in these photos.
 *
 * @param isAll whether the user may name the faces in all of them.
 */
fun RecognitionController.hasFaces(photos: List<Photo>, isAll: Boolean = false): Boolean =
    waiting(photos) > 0 || known.bundles(photos, isAll).let { it.suggested.isNotEmpty() || it.unnamed.isNotEmpty() || it.once.isNotEmpty() }

/** How many of these photos the user can still scan. */
fun RecognitionController.waiting(photos: List<Photo>): Int = pending.orEmpty().let { ids -> photos.count { it.id in ids } }
