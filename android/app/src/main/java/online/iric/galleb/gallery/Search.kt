package online.iric.galleb.gallery

import java.text.Collator
import java.text.Normalizer
import java.time.DateTimeException
import java.time.LocalDate
import java.util.Locale
import kotlinx.serialization.Serializable

/** The gallery service searches for texts of up to as many characters. */
const val SEARCH_TEXT_LENGTH = 200

private const val MAX_TAG = 50
private const val MAX_CAMERA = 1024

/**
 * What the user looks for. Every part that is empty or false allows all photos.
 *
 * @property from the first day as yyyy-mm-dd.
 * @property to the last day.
 * @property uploaderId is an [Uploader.id].
 * @property personId is the [AlbumPerson.id] of somebody in the photos.
 */
@Serializable
data class SearchQuery(
    val text: String = "",
    val albumId: String = "",
    val from: String = "",
    val to: String = "",
    val uploaderId: String = "",
    val personId: String = "",
    val tag: String = "",
    val camera: String = "",
    val hasLocation: Boolean = false,
    val isFavorite: Boolean = false,
) {
    val filters: List<SearchFilter> get() = SearchFilter.entries.filter { it.isUsed(this) }

    val isEmpty: Boolean get() = this == SearchQuery()

    fun withoutFilters() = SearchQuery(text)

    /** The same query as the gallery service understands it. */
    fun tidy(): SearchQuery {
        val days = listOf(from, to).map { if (isDay(it)) it else "" }
        val isReversed = days.none(String::isEmpty) && days[0] > days[1]
        return copy(
            text = text.trim().take(SEARCH_TEXT_LENGTH),
            from = days[if (isReversed) 1 else 0],
            to = days[if (isReversed) 0 else 1],
            tag = tag.trim().take(MAX_TAG),
            camera = camera.trim().take(MAX_CAMERA),
        )
    }

    private fun isDay(value: String) = value.length == 10 && try {
        LocalDate.parse(value)
        true
    } catch (_: DateTimeException) {
        false
    }
}

/** A person in a searchable photo, with the stable ID of a connected group when there is one. */
data class SearchablePerson(val id: String, val name: String, val searchId: String)

/** A photo with everything that a search looks at. */
class SearchablePhoto(
    val photo: Photo, val camera: String = "", val hasLocation: Boolean = false, val people: List<SearchablePerson> = emptyList(),
)

/**
 * The filters in the order in which the app shows them. The gallery service has the same ones.
 *
 * @property isUsed whether a query has this filter.
 * @property without gives the query without this filter.
 * @property test begins to look through an album, and then tells for each of its photos whether it belongs to the results.
 */
enum class SearchFilter(
    val isUsed: (SearchQuery) -> Boolean,
    val without: (SearchQuery) -> SearchQuery,
    val test: (SearchQuery, Album) -> (SearchablePhoto) -> Boolean,
) {
    Album({ it.albumId.isNotEmpty() }, { it.copy(albumId = "") }, { query, album -> { album.id == query.albumId } }),
    Period(
        { it.from.isNotEmpty() || it.to.isNotEmpty() },
        { it.copy(from = "", to = "") },
        { query, album ->
            { found ->
                val date = album.details?.let { photoDate(found.photo, it) }?.value?.take(10)
                // A date may be known less precisely, for example only its month.
                date != null && date >= query.from.take(date.length) && date <= query.to.ifEmpty { "9999-12-31" }.take(date.length)
            }
        },
    ),
    Uploader(
        { it.uploaderId.isNotEmpty() },
        { it.copy(uploaderId = "") },
        { query, _ -> { it.photo.uploader?.id == query.uploaderId } },
    ),
    Person(
        { it.personId.isNotEmpty() },
        { it.copy(personId = "") },
        { query, _ -> { found -> found.people.any { it.id == query.personId || it.searchId == query.personId } } },
    ),
    Tag(
        { it.tag.isNotEmpty() },
        { it.copy(tag = "") },
        { query, _ -> hasText(query.tag) { it.photo.description?.tags.orEmpty() } },
    ),
    Camera(
        { it.camera.isNotEmpty() },
        { it.copy(camera = "") },
        { query, _ -> hasText(query.camera) { listOf(it.camera) } },
    ),
    Location({ it.hasLocation }, { it.copy(hasLocation = false) }, { _, _ -> { it.hasLocation } }),
    Favorite({ it.isFavorite }, { it.copy(isFavorite = false) }, { _, _ -> { it.photo.isFavorite == true } }),
}

private fun hasText(wanted: String, values: (SearchablePhoto) -> List<String>): (SearchablePhoto) -> Boolean {
    val folded = fold(wanted)
    return { found -> values(found).any { fold(it) == folded } }
}

/** The photos of an album that belong to the results, by the rules of the gallery service. */
fun matchingPhotos(query: SearchQuery, album: Album, photos: List<SearchablePhoto>): List<Photo> {
    val tests = query.filters.map { it.test(query, album) }
    val title = fold(album.title)
    // The title of the album counts for all its photos.
    val words = searchWords(query.text).filterNot { it in title }
    return photos.filter { found ->
        tests.all { it(found) } && (words.isEmpty() || fold(found.text()).let { text -> words.all { it in text } })
    }.map(SearchablePhoto::photo)
}

private fun SearchablePhoto.text(): String =
    (listOf(photo.name, photo.description?.caption.orEmpty(), camera) + photo.description?.tags.orEmpty()).joinToString("\n")

/** The words of a search, all of which have to occur. */
fun searchWords(text: String): List<String> = fold(text).split(Regex("\\s+")).filter(String::isNotEmpty)

/** Letters that are not a plain letter with an accent. */
private val PLAIN_LETTERS = mapOf(
    'đ' to "d", 'ð' to "d", 'ł' to "l", 'ø' to "o", 'ħ' to "h", 'ı' to "i", 'ß' to "ss", 'æ' to "ae", 'œ' to "oe", 'þ' to "th",
)

/** Leaves out capital letters and accents, so that "sarac" finds "Šarac". The gallery service does the same. */
fun fold(value: String): String = buildString(value.length) {
    Normalizer.normalize(value.lowercase(Locale.ROOT), Normalizer.Form.NFD).forEach { letter ->
        if (letter !in '\u0300'..'\u036f') append(PLAIN_LETTERS[letter] ?: letter)
    }
}

/**
 * A part of the results. The gallery service looks through a limited number of photos at once.
 *
 * @property checked how many photos it looked at in this step.
 * @property cursor continues the search, or null at its end.
 */
class SearchStep(val photos: List<Favorite>, val checked: Int, val cursor: String?)

/** The album-local part of a person offered by the search filter. */
@Serializable
data class AlbumPersonPart(val id: String, val name: String, val albumId: String, val photoCount: Int = 1)

/** Somebody in the photos, grouped across albums only when the same human is connected. */
@Serializable
data class AlbumPerson(
    val id: String,
    val name: String,
    val albumId: String,
    val people: List<AlbumPersonPart> = emptyList(),
    val groupId: String? = null,
)

/** What the user can choose in the filters. */
data class SearchChoices(
    val tags: List<String> = emptyList(),
    val cameras: List<String> = emptyList(),
    val uploaders: List<Uploader> = emptyList(),
    val people: List<AlbumPerson> = emptyList(),
) {
    /** Both together, sorted and without repetitions. */
    operator fun plus(other: SearchChoices): SearchChoices {
        val order = Collator.getInstance()
        val joinedPeople = (people + other.people).groupBy(AlbumPerson::id).map { (id, group) ->
            val parts = group.flatMap { person ->
                person.people.ifEmpty { listOf(AlbumPersonPart(person.id, person.name, person.albumId)) }
            }.groupBy(AlbumPersonPart::id).map { (_, same) ->
                same.first().copy(photoCount = same.sumOf(AlbumPersonPart::photoCount))
            }
            if (parts.size == 1 && group.all { it.people.isEmpty() }) return@map group.first()
            val names = parts.groupBy { tidyName(it.name).lowercase() }.map { (_, same) ->
                same.first().name to same.sumOf(AlbumPersonPart::photoCount)
            }
            val own = parts.firstOrNull { it.id == id }
            val name = own?.name ?: names.maxBy { it.second }.first
            val albumId = own?.albumId ?: parts.maxBy(AlbumPersonPart::photoCount).albumId
            AlbumPerson(id, name, albumId, parts, group.firstNotNullOfOrNull(AlbumPerson::groupId))
        }.sortedWith(compareBy(order, AlbumPerson::name))
        return SearchChoices(
            (tags + other.tags).distinctBy(::fold).sortedWith(order),
            (cameras + other.cameras).distinctBy(::fold).sortedWith(order),
            (uploaders + other.uploaders).distinctBy(Uploader::id).sortedWith(compareBy(order, Uploader::name)),
            joinedPeople,
        )
    }
}

/** A part of the choices. */
class ChoicesStep(val choices: SearchChoices, val cursor: String?)
