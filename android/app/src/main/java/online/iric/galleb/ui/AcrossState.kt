package online.iric.galleb.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import online.iric.galleb.gallery.Everybody
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import online.iric.galleb.recognition.AcrossAlbums
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.RecognizedPhoto
import online.iric.galleb.recognition.SamePerson
import online.iric.galleb.recognition.compareAlbums

/** How long the faces of other albums are kept before they are read again, in milliseconds. */
private const val MEMORY = 10 * 60_000L

/** How many albums are read at the same time. */
private const val READERS = 3

/**
 * Remembers the people of all albums that the user may change, to compare them with those of the open album. Everything
 * stays in the memory of this device until the user signs out: neither the comparison nor its results are sent anywhere.
 *
 * Runs on the main thread. The website has the same in src/recognition/across-state.ts.
 *
 * @param usable the albums whose faces may be compared: recognition is on, with the version of this app, and the user
 * may tag people.
 */
@Stable
class OtherAlbums(
    private val scope: CoroutineScope,
    private val faces: PhotoFaces,
    private val recognition: FaceRecognition,
    private val usable: () -> Set<String>,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private class Known(val photos: List<RecognizedPhoto>, val readAt: Long)

    var everybody by mutableStateOf<Everybody?>(null)
        private set
    private var known by mutableStateOf(emptyMap<String, Known>())

    /** Pairs of people whom the user wants to be asked about another time. */
    var later by mutableStateOf(emptySet<Set<String>>())
        private set

    /** Counts how often everything was forgotten, because it then has to be loaded again. */
    var version by mutableIntStateOf(0)
        private set

    private var running: Job? = null
    private var runningFor: Any? = null
    private var readFor: Any? = null
    private var readAt = 0L

    /** Changes whenever a comparison may have another result. */
    val key: Any get() = listOf(everybody, known, later, usable())

    /**
     * Reads who is in all albums, and the faces of the others as far as they are not known. Never fails: without an
     * answer there are no questions.
     *
     * @param hasFaces whether the open album has something to compare those faces with.
     */
    fun load(albumId: String, hasFaces: Boolean, isFresh: Boolean = false): Job {
        // From now on only the page of the album knows what changes there.
        if (albumId in known) known = known - albumId
        val key = Triple(albumId, usable(), hasFaces)
        running?.let { if (!isFresh && it.isActive && runningFor == key) return it }
        if (!isFresh && everybody != null && readFor == key && now() - readAt <= MEMORY) return Job().apply { complete() }
        running?.cancel()
        runningFor = key
        return scope.launch {
            val found = try {
                faces.everybody()
            } catch (_: GalleryException) {
                null
            }
            if (found != null && hasFaces) readFaces(found, albumId)
            // Only together with their faces, because people without any would be compared by name.
            everybody = found
            readFor = key
            readAt = now()
        }.also { running = it }
    }

    private suspend fun readFaces(everybody: Everybody, albumId: String) = coroutineScope {
        val allowed = usable() - albumId
        val readers = Semaphore(READERS)
        everybody.humans.flatMap { it.people }.map { it.albumId }.distinct()
            .filter { id -> id in allowed && known[id]?.let { now() - it.readAt <= MEMORY } != true }
            .forEach { id ->
                launch {
                    readers.withPermit {
                        try {
                            val photos = recognition.read(id).photos
                            known = known + (id to Known(photos, now()))
                        } catch (_: GalleryException) {
                            // An album that cannot be read is left out.
                        }
                    }
                }
            }
    }

    /** The faces of the albums that may still be compared. */
    fun photos(): Map<String, List<RecognizedPhoto>> = usable().let { allowed ->
        known.filterKeys { it in allowed }.mapValues { it.value.photos }
    }

    fun postpone(question: SamePerson) {
        later = later + question.pairs
    }

    /** People or faces changed. What the user postponed stays so. */
    fun forget() {
        running?.cancel()
        running = null
        everybody = null
        known = emptyMap()
        version++
    }
}

enum class Reply { Yes, No, Later }

/**
 * What became of an answer to "Are these two the same person?"
 *
 * @property here the one in the open album.
 * @property problem why it could not be saved.
 */
class SamePersonAnswer(val reply: Reply, val here: HumanPerson, val there: HumanPerson, val problem: Problem? = null)

/**
 * Finds people of other albums in the open one, and connects them only when the user says so.
 *
 * @param known the faces of the open album, which also get the suggestions.
 * @param canCompare whether recognition can be used in the open album. Without it only the names are compared.
 * @param onConnected is called after two people became one.
 */
@Stable
class AcrossController(
    private val scope: CoroutineScope,
    private val api: PhotoFaces,
    private val albumId: String,
    private val others: OtherAlbums,
    private val known: KnownFaces,
    private val canCompare: () -> Boolean,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val onConnected: () -> Unit = {},
) {
    val questions: List<SamePerson> get() = known.across.questions
    var isAnswering by mutableStateOf(false)
        private set
    var answer by mutableStateOf<SamePersonAnswer?>(null)
        private set
    private var comparisons = 0

    /** Call [load] after every change of this. */
    val loadKey: Any get() = listOf(others.version, canCompare(), known.isLoaded, known.problem != null, known.hasFaces)

    /** Call [compare] after every change of this. */
    val compareKey: Any get() = listOf(others.key, known.ownKey, canCompare())

    /** @param isFresh asks again who is in the albums. The faces of the other albums are still kept for a while. */
    fun load(isFresh: Boolean = false): Job = scope.launch {
        if (canCompare()) {
            known.settle()
            // Not known yet whether there are faces. The next change of loadKey comes back here.
            if (!known.isLoaded && known.problem == null) return@launch
        }
        others.load(albumId, canCompare() && known.hasFaces, isFresh).join()
        compare()
    }

    /** Loads again, but only if somebody has looked at it. */
    fun refresh() {
        if (others.everybody != null) load(isFresh = true)
    }

    suspend fun compare() {
        val turn = ++comparisons
        val everybody = others.everybody
        val isComparable = canCompare()
        // Before the faces are here, everybody would be compared by name.
        if (isComparable && !known.isLoaded && known.problem == null) return
        val photos = others.photos() - albumId + (if (isComparable) known.photos?.let { mapOf(albumId to it) } else null).orEmpty()
        val names = known.names
        val suggested = known.suggested
        val later = others.later
        val result = if (everybody == null) AcrossAlbums() else withContext(dispatcher) {
            compareAlbums(albumId, names, everybody, photos, suggested, later)
        }
        if (turn == comparisons) known.across = result
    }

    fun answer(question: SamePerson, reply: Reply) {
        if (isAnswering) return
        val here = question.here(albumId)
        val there = question.other.main
        isAnswering = true
        answer = null
        scope.launch {
            try {
                val problem = try {
                    when (reply) {
                        Reply.Yes -> api.join(albumId, here.id, there.place)
                        Reply.No -> api.different(albumId, here.id, there.place)
                        Reply.Later -> others.postpone(question)
                    }
                    null
                } catch (e: GalleryException) {
                    e.problem
                }
                if (reply == Reply.Yes && problem == null) onConnected()
                // Somebody else may have changed these people, which can be why it failed.
                if (reply == Reply.Later) compare() else load(isFresh = true).join()
                answer = SamePersonAnswer(reply, here, there, problem)
            } finally {
                isAnswering = false
            }
        }
    }

    fun clear() {
        answer = null
    }
}

/** The person of [SamePerson.own] in the open album. */
fun SamePerson.here(albumId: String): HumanPerson = own.people.first { it.albumId == albumId }
