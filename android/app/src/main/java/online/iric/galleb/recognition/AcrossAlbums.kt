package online.iric.galleb.recognition

import online.iric.galleb.gallery.Everybody
import online.iric.galleb.gallery.Human
import online.iric.galleb.gallery.tidyName

/*
 * Compares the people of several albums on the device of somebody who may change all of them. The website has the same
 * steps in src/recognition/across.ts, and recognition/tests/expected.json holds an example that both must reproduce.
 */

/**
 * From here on, faces of two albums are suggested to be the same person. Higher than within one album, because all
 * albums together have many more people: among 200, a stranger resembled somebody in up to 8 of 100 cases with the
 * limit of one album, and in at most 1 with this one.
 */
private const val ACROSS_LIMIT = 0.5

/** The service connects a person in at most this many albums. */
private const val MOST_ALBUMS = 45

/**
 * "Are these two the same person?"
 *
 * @property own somebody in the album on the page.
 * @property byName whether their faces could not be compared, so that only the names tell.
 */
data class SamePerson(val own: Human, val other: Human, val byName: Boolean) {
    /** Every pair of people that the question is about. */
    val pairs: List<Set<String>> get() = own.people.flatMap { a -> other.people.map { b -> setOf(a.id, b.id) } }
}

/**
 * @property questions the most similar first, and everybody at most once: the next question depends on the answer.
 * @property suggestions who the faces without a name could be, by the ID of the face.
 */
data class AcrossAlbums(val questions: List<SamePerson> = emptyList(), val suggestions: Map<String, Human> = emptyMap())

private fun key(name: String) = tidyName(name).lowercase()

/**
 * Finds out who of other albums is also in this one.
 *
 * @param names the people of this album.
 * @param photos the scanned photos of every album whose faces may be compared.
 * @param suggested the faces that already have a suggestion from this album.
 * @param later pairs of people that are not asked about.
 */
fun compareAlbums(
    albumId: String, names: List<String>, everybody: Everybody, photos: Map<String, List<RecognizedPhoto>>,
    suggested: Set<String>, later: Set<Set<String>>,
): AcrossAlbums {
    class Match(val a: Int, val b: Int, val value: Double)

    val humans = everybody.humans
    val middles = humans.map { human ->
        Middle().also { middle ->
            for (person in human.people) {
                for (face in photos[person.albumId].orEmpty().flatMap(RecognizedPhoto::faces)) {
                    if (face.personId == person.id) middle.add(face.data.unit())
                }
            }
        }
    }
    val answered = everybody.different.map { it.toSet() }.toSet()
    val own = humans.indices.filter { index -> humans[index].people.any { it.albumId == albumId } }
    val others = humans.indices.filter { it !in own && albumId !in humans[it].albumIds }

    val similar = mutableListOf<Match>()
    val namesakes = mutableListOf<Match>()
    // People who resemble somebody with a name here. Unnamed faces would only repeat that question.
    val resembling = mutableSetOf<Int>()
    for (a in own) {
        val keys = humans[a].people.map { key(it.name) }.toSet()
        for (b in others) {
            val known = !middles[a].isEmpty && !middles[b].isEmpty
            val value = if (known) middles[a].similarity(middles[b]) else 0.0
            if (if (known) value < ACROSS_LIMIT else humans[b].people.none { key(it.name) in keys }) continue
            if (setOf(a, b) in answered) continue
            if (known) resembling += b
            val albums = humans[a].albumIds + humans[b].albumIds
            if (albums.size > MOST_ALBUMS || albums.toSet().size < albums.size) continue
            if (SamePerson(humans[a], humans[b], !known).pairs.any(later::contains)) continue
            (if (known) similar else namesakes) += Match(a, b, value)
        }
    }
    val asked = mutableSetOf<Int>()
    val questions = mutableListOf<SamePerson>()
    for ((pairs, byName) in listOf(similar.sortedByDescending(Match::value) to false, namesakes to true)) {
        for (pair in pairs) {
            if (pair.a in asked || pair.b in asked) continue
            asked += listOf(pair.a, pair.b)
            questions += SamePerson(humans[pair.a], humans[pair.b], byName)
        }
    }

    // Naming a face here must not give it to somebody else who already has that name.
    val taken = names.map(::key).toSet()
    val candidates = others.filter {
        !middles[it].isEmpty && it !in resembling && humans[it].albumIds.size < MOST_ALBUMS && key(humans[it].main.name) !in taken
    }
    val suggestions = mutableMapOf<String, Human>()
    class Guess(val face: String, val human: Int, val value: Double)
    for (photo in if (candidates.isEmpty()) emptyList() else photos[albumId].orEmpty()) {
        val guesses = photo.faces.filter { it.personId == null && it.area != null && it.id !in suggested }.flatMap { face ->
            val unit = face.data.unit()
            candidates.filter { index -> humans[index].people.none { it.id in face.rejected } }
                .map { Guess(face.id, it, middles[it].similarityTo(unit)) }
                .filter { it.value >= ACROSS_LIMIT }
        }
        val present = mutableSetOf<Int>()
        for (guess in guesses.sortedByDescending(Guess::value)) {
            if (guess.face in suggestions || guess.human in present) continue
            suggestions[guess.face] = humans[guess.human]
            present += guess.human
        }
    }
    return AcrossAlbums(questions, suggestions)
}
