package online.iric.galleb.recognition

import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FaceTag

/*
 * Compares face data on the device of the person who looks at it. The website has the same steps in
 * src/recognition/match.ts, and recognition/tests/expected.json holds an example that both must reproduce.
 */

/** A drawn area is usually larger than the found one, so a moderate overlap is enough. As in api/recognition.js. */
private const val SMALLEST_OVERLAP = 0.2

/** From here on, a face is suggested to be a person. In measurements, 1 of 300 strangers got a suggestion. */
private const val SUGGESTION_LIMIT = 0.42

/** From here on, faces without a name count as one person. Higher, because nobody checks a group face by face. */
private const val GROUP_LIMIT = 0.5

/** A face together with its photo. */
data class FoundFace(val photoId: String, val face: RecognizedFace) {
    val key get() = FaceKey(photoId, face.id)
}

private fun overlap(a: FaceArea, b: FaceArea): Double {
    val width = min(a.x + a.width, b.x + b.width) - max(a.x, b.x)
    val height = min(a.y + a.height, b.y + b.height) - max(a.y, b.y)
    if (width <= 0 || height <= 0) return 0.0
    return width * height / (a.width * a.height + b.width * b.height - width * height)
}

/**
 * Finds the tag that names each face of one photo: the best overlaps first, and every tag names one face.
 *
 * @param faces the areas by the ID of the face.
 */
fun matchTags(faces: Map<String, FaceArea?>, tags: List<FaceTag>): Map<String, FaceTag> {
    class Overlap(val face: String, val tag: FaceTag, val value: Double)

    val pairs = faces.flatMap { (id, area) ->
        tags.map { tag -> Overlap(id, tag, tag.area?.let { drawn -> area?.let { overlap(it, drawn) } } ?: 0.0) }
    }
        .filter { it.value >= SMALLEST_OVERLAP }
        .sortedWith(compareByDescending<Overlap> { it.value }.thenBy { it.face + it.tag.id })
    val matches = mutableMapOf<String, FaceTag>()
    val used = mutableSetOf<String>()
    for (pair in pairs) {
        if (pair.face in matches || pair.tag.id in used) continue
        matches[pair.face] = pair.tag
        used += pair.tag.id
    }
    return matches
}

/** The sum of face data scaled to the same length. It points to the middle of the faces. */
internal open class Middle {
    private val sum = DoubleArray(FaceData.SIZE)
    private var length = 0.0
    val isEmpty get() = length == 0.0

    fun add(unit: DoubleArray, factor: Int = 1) {
        var squares = 0.0
        for (i in sum.indices) {
            val value = sum[i] + factor * unit[i]
            sum[i] = value
            squares += value * value
        }
        length = sqrt(squares)
    }

    /** The cosine similarity: 1 for the same direction, about 0 for unrelated faces. */
    fun similarity(other: Middle) =
        if (length > 0 && other.length > 0) dot(sum, other.sum) / (length * other.length) else 0.0

    fun similarityTo(unit: DoubleArray) = if (length > 0) dot(sum, unit) / length else 0.0
}

private fun dot(a: DoubleArray, b: DoubleArray): Double {
    var sum = 0.0
    for (i in a.indices) sum += a[i] * b[i]
    return sum
}

internal fun FaceData.unit(): DoubleArray {
    var squares = 0.0
    for (value in values) squares += value * value
    val length = sqrt(squares)
    return DoubleArray(values.size) { values[it] / length }
}

/** Who the faces without a name could be, by the ID of the face. A person is suggested once per photo at most. */
fun suggestPeople(photos: List<RecognizedPhoto>): Map<String, String> {
    class Guess(val face: String, val person: String, val value: Double)

    val people = linkedMapOf<String, Middle>()
    for (face in photos.flatMap(RecognizedPhoto::faces)) {
        if (face.personId != null) people.getOrPut(face.personId, ::Middle).add(face.data.unit())
    }
    if (people.isEmpty()) return emptyMap()
    val suggestions = mutableMapOf<String, String>()
    for (photo in photos) {
        val faces = photo.faces
        val present = faces.mapNotNullTo(mutableSetOf(), RecognizedFace::personId)
        val guesses = faces.filter { it.personId == null && it.area != null }.flatMap { face ->
            val unit = face.data.unit()
            people.filterKeys { it !in present && it !in face.rejected }
                .map { (person, middle) -> Guess(face.id, person, middle.similarityTo(unit)) }
                .filter { it.value >= SUGGESTION_LIMIT }
        }
        for (guess in guesses.sortedByDescending(Guess::value)) {
            if (guess.face in suggestions || guess.person in present) continue
            suggestions[guess.face] = guess.person
            present += guess.person
        }
    }
    return suggestions
}

private class Group : Middle() {
    val members = mutableListOf<Int>()
    val photos = mutableSetOf<String>()
}

private class Likeness(val a: Group, val b: Group, val value: Double)

/** Puts similar faces together, the largest group first. Nobody is twice in one photo. */
suspend fun groupFaces(found: List<FoundFace>): List<List<FoundFace>> {
    val units = found.map { it.face.data.unit() }
    val groups = mutableListOf<Group>()
    val home = arrayOfNulls<Group>(found.size)

    fun join(index: Int, group: Group) {
        group.add(units[index])
        group.members += index
        group.photos += found[index].photoId
        home[index] = group
    }

    fun place(index: Int) {
        var best: Group? = null
        var most = GROUP_LIMIT
        for (group in groups) {
            if (found[index].photoId in group.photos) continue
            val value = group.similarityTo(units[index])
            if (value > most) {
                best = group
                most = value
            }
        }
        join(index, best ?: Group().also(groups::add))
    }

    for (index in found.indices) {
        place(index)
        currentCoroutineContext().ensureActive()
    }

    // The first faces of a person can have started two groups.
    var pairs = mutableListOf<Likeness>()
    fun compare(a: Group, b: Group) {
        if (b.photos.any(a.photos::contains)) return
        val value = a.similarity(b)
        if (value > GROUP_LIMIT) pairs += Likeness(a, b, value)
    }
    for (i in groups.indices) {
        for (j in i + 1 until groups.size) compare(groups[i], groups[j])
        currentCoroutineContext().ensureActive()
    }
    while (true) {
        val best = pairs.maxByOrNull(Likeness::value) ?: break
        val (a, b) = best.a to best.b
        for (index in b.members) join(index, a)
        groups -= b
        pairs = pairs.filterTo(mutableListOf()) { it.a !== a && it.a !== b && it.b !== a && it.b !== b }
        for (group in groups) if (group !== a) compare(a, group)
        currentCoroutineContext().ensureActive()
    }

    // Early faces were placed before their group was complete.
    repeat(2) {
        for (index in found.indices) {
            val group = checkNotNull(home[index])
            if (group.members.size > 1) {
                group.add(units[index], factor = -1)
                group.members -= index
                group.photos -= found[index].photoId
                place(index)
            }
            currentCoroutineContext().ensureActive()
        }
    }
    return groups.map { it.members.sorted() }
        .sortedWith(compareByDescending<List<Int>> { it.size }.thenBy { it.first() })
        .map { members -> members.map(found::get) }
}
