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
import kotlinx.coroutines.withContext
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FacePhoto
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.PersonName
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.recognition.AcrossAlbums
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.FoundFace
import online.iric.galleb.recognition.RECOGNITION_OFF
import online.iric.galleb.recognition.Recognized
import online.iric.galleb.recognition.RecognizedFace
import online.iric.galleb.recognition.RecognizedPhoto
import online.iric.galleb.recognition.groupFaces
import online.iric.galleb.recognition.matchTags
import online.iric.galleb.recognition.suggestPeople

/**
 * A face that recognition found and nobody named.
 *
 * @property area the place in the photo as it is shown in the version [editVersion].
 * @property person whom it looks like. This is only a guess.
 * @property from set when [person] belongs to another album. A name then also connects the two.
 */
data class OpenFace(
    val key: FaceKey, val area: FaceArea, val editVersion: Int, val person: PersonName?, val from: HumanPerson? = null,
) {
    val photo get() = FacePhoto(key.photoId, area, editVersion)
}

/** Faces that the user can answer together. */
class FaceBundle(val faces: List<OpenFace>, val person: PersonName? = null) {
    val key: String = person?.id ?: faces.first().key.id

    /** Set when the [person] belongs to another album. */
    val from: HumanPerson? = faces.first().from

    /** The largest one shows the most. */
    val best: OpenFace = faces.maxBy { it.area.width * it.area.height }
    val photoCount: Int = faces.distinctBy { it.key.photoId }.size
}

/**
 * @property suggested faces that look like somebody with a name.
 * @property unnamed faces that look like the same person, for everybody who is in several photos.
 * @property once faces that look like no other.
 */
class FaceBundles(
    val suggested: List<FaceBundle> = emptyList(),
    val unnamed: List<FaceBundle> = emptyList(),
    val once: List<FaceBundle> = emptyList(),
)

/**
 * What recognition knows about the faces of one album. Comparing them happens here, on the device of the user.
 *
 * Runs on the main thread, and leaves the calculations to the [dispatcher].
 *
 * @param onTurnedOff is called when an Admin turned recognition off meanwhile.
 */
@Stable
class KnownFaces(
    private val scope: CoroutineScope,
    private val api: FaceRecognition,
    private val albumId: String,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val onTurnedOff: () -> Unit = {},
) {
    private var data by mutableStateOf<Recognized?>(null)

    /** The ID of the person whom a face looks like, by the ID of the face. */
    private var guesses by mutableStateOf(emptyMap<String, String>())

    /** The IDs of faces that look alike, or null before they were compared for the first time. */
    private var groups by mutableStateOf<List<List<String>>?>(null)

    /** What a comparison with other albums found. */
    var across by mutableStateOf(AcrossAlbums())
        internal set

    /** Why the faces could not be loaded. */
    var problem by mutableStateOf<Problem?>(null)
        private set
    val isLoaded get() = data != null
    val hasPhotos get() = data?.photos.orEmpty().isNotEmpty()
    val hasFaces get() = data?.photos.orEmpty().any { it.faces.isNotEmpty() }

    /** Every scanned photo, or null while that is not known. */
    val photos: List<RecognizedPhoto>? get() = data?.photos
    val names: List<String> get() = data?.people.orEmpty().map(PersonName::name)

    /** The IDs of the faces that look like somebody of this album. */
    val suggested: Set<String> get() = guesses.keys

    /** Changes with everything that is known about this album alone. */
    val ownKey: Any get() = data to guesses

    private var reading: Job? = null
    private var guessing: Job? = null

    /** Tells a running [load] that its answer may be older than what the user did meanwhile. */
    private var changes = 0

    /** @param isFresh asks the gallery again even if the faces are known. */
    fun load(isFresh: Boolean = false) {
        if (reading?.isActive == true) {
            if (isFresh) changes++
            return
        }
        if (isLoaded && !isFresh) return
        problem = null
        reading = scope.launch {
            try {
                do {
                    val before = changes
                    val found = api.read(albumId)
                    val people = withContext(dispatcher) { suggestPeople(found.photos) }
                    if (before == changes) {
                        guessing?.cancel()
                        data = found
                        guesses = people
                    }
                } while (before != changes)
            } catch (e: GalleryException) {
                problem = e.problem
                if (!e.problem.isTemporary) {
                    data = null
                    groups = null
                }
                if ((e.problem as? Problem.Failed)?.code == RECOGNITION_OFF) onTurnedOff()
            }
        }
    }

    /** Waits for a running [load]. */
    suspend fun settle() {
        reading?.join()
    }

    /** Loads the faces again, but only if somebody has looked at them. */
    fun refresh() {
        if (isLoaded || reading?.isActive == true) load(isFresh = true)
    }

    fun forget() {
        reading?.cancel()
        guessing?.cancel()
        data = null
        guesses = emptyMap()
        groups = null
        across = AcrossAlbums()
        problem = null
    }

    /** Loads the faces for a photo in the viewer, also when an edit changed their places. */
    fun visit(photoId: String, editVersion: Int?) {
        val photo = data?.photos?.find { it.photoId == photoId }
        load(isFresh = photo != null && photo.editVersion != (editVersion ?: 0))
    }

    /** The faces without a name in one photo. None while their places belong to another version of the photo. */
    fun openIn(photoId: String, editVersion: Int?): List<OpenFace> =
        data?.photos.orEmpty().filter { it.photoId == photoId && it.editVersion == (editVersion ?: 0) }.flatMap(::open)

    /**
     * @param photos those with faces that the user may name.
     * @param isAll whether that is so for all of them, and not only for those that the user may describe.
     */
    fun bundles(photos: List<Photo>, isAll: Boolean = false): FaceBundles {
        val allowed = photos.filter { isAll || it.description?.canEdit == true }.mapTo(mutableSetOf(), Photo::id)
        val open = data?.photos.orEmpty().filter { it.photoId in allowed }.flatMap(::open)
        val suggested = open.filter { it.person != null }.groupBy { it.person }.map { (person, faces) -> FaceBundle(faces, person) }
        val unknown = open.filter { it.person == null }.associateBy { it.key.id }
        val alike = groups.orEmpty().map { it.mapNotNull(unknown::get) }.filter { it.isNotEmpty() }
            .sortedByDescending { it.size }.map(::FaceBundle)
        return FaceBundles(
            suggested.sortedWith(compareByDescending<FaceBundle> { it.faces.size }.thenBy { it.person?.name.orEmpty().lowercase() }),
            unnamed = alike.filter { it.faces.size > 1 },
            once = alike.filter { it.faces.size == 1 },
        )
    }

    /** Puts the faces that look like nobody with a name into groups. Call it again after every change of [groupKey]. */
    suspend fun group(photos: List<Photo>) {
        val known = data ?: return
        val shown = photos.mapTo(mutableSetOf(), Photo::id)
        val faces = known.photos.filter { it.photoId in shown }.flatMap { photo ->
            photo.faces.filter { it.personId == null && it.area != null && guessFor(it) == null && guessElsewhere(it) == null }
                .map { FoundFace(photo.photoId, it) }
        }
        groups = withContext(dispatcher) { groupFaces(faces) }.map { group -> group.map { it.face.id } }
    }

    val groupKey: Any get() = ownKey to across.suggestions

    /** The gallery gave these faces a name. */
    fun named(faces: List<FaceKey>, person: PersonName) {
        val ids = faces.mapTo(mutableSetOf(), FaceKey::id)
        change(listOf(person)) { face -> if (face.id in ids) face.copy(personId = person.id) else face }
    }

    /** The gallery remembers that these faces are not this person. */
    fun rejected(faces: List<FaceKey>, personId: String) {
        val ids = faces.mapTo(mutableSetOf(), FaceKey::id)
        change { face -> if (face.id in ids) face.copy(rejected = face.rejected + personId) else face }
    }

    /** Names the faces of a photo after its [tags], which may have changed. */
    fun tagged(photoId: String, editVersion: Int?, tags: List<FaceTag>) {
        val photo = data?.photos?.find { it.photoId == photoId && it.editVersion == (editVersion ?: 0) } ?: return
        val names = matchTags(photo.faces.associate { it.id to it.area }, tags).mapValues { it.value.person.id }
        // A face that was cut off keeps its name, because its tag has no place here either.
        val changed = photo.faces.filter { it.area != null && it.personId != names[it.id] }.mapTo(mutableSetOf(), RecognizedFace::id)
        if (changed.isEmpty()) return
        change(tags.map(FaceTag::person)) { face ->
            if (face.id in changed) face.copy(personId = names[face.id], rejected = face.rejected + listOfNotNull(face.personId)) else face
        }
    }

    private fun change(people: List<PersonName> = emptyList(), change: (RecognizedFace) -> RecognizedFace) {
        changes++
        val known = data ?: return
        val new = people.mapTo(mutableSetOf(), PersonName::id)
        val photos = known.photos.map { photo -> photo.copy(faces = photo.faces.map(change)) }
        data = Recognized(photos, known.people.filter { it.id !in new } + people.distinctBy(PersonName::id))
        guessing?.cancel()
        guessing = scope.launch { guesses = withContext(dispatcher) { suggestPeople(photos) } }
    }

    private fun open(photo: RecognizedPhoto): List<OpenFace> = photo.faces.mapNotNull { face ->
        if (face.personId != null || face.area == null) return@mapNotNull null
        val own = guessFor(face)
        val from = if (own == null) guessElsewhere(face) else null
        OpenFace(FaceKey(photo.photoId, face.id), face.area, photo.editVersion, own ?: from?.let { PersonName(it.id, it.name) }, from)
    }

    /** The guesses may be older than the last answer of the user. */
    private fun guessFor(face: RecognizedFace): PersonName? {
        val id = guesses[face.id]?.takeIf { it !in face.rejected } ?: return null
        return data?.people?.find { it.id == id }
    }

    /** Somebody of another album whom the face looks like. */
    private fun guessElsewhere(face: RecognizedFace): HumanPerson? =
        across.suggestions[face.id]?.takeIf { human -> human.people.none { it.id in face.rejected } }?.main
}
