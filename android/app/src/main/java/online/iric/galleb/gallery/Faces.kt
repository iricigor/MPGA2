package online.iric.galleb.gallery

import java.text.Normalizer
import kotlinx.serialization.Serializable

/** What members of an album can do with the people in its photos. */
@Serializable
data class FaceRules(val nameLength: Int)

/** Somebody in the photos of one album. This is only a name: it has nothing to do with members and accounts. */
@Serializable
data class PersonName(val id: String, val name: String)

/**
 * @property area is null when nobody marked the face.
 * @property editVersion is the one of the [Photo].
 */
@Serializable
data class FacePhoto(val photoId: String, val area: FaceArea? = null, val editVersion: Int = 0)

/**
 * @property face the photo that shows the face best.
 * @property photoIds only known after asking for this person.
 */
@Serializable
data class Person(
    val id: String,
    val name: String,
    val photoCount: Int,
    val face: FacePhoto? = null,
    val photoIds: List<String> = emptyList(),
)

/**
 * A person in one photo, with or without a marked face.
 *
 * @property area is relative to the photo as members see it, which may be edited.
 * @property hidden whether the face was marked, but the edited photo is cropped without it.
 */
@Serializable
data class FaceTag(val id: String, val person: PersonName, val area: FaceArea? = null, val hidden: Boolean = false)

/** @property album its latest state, because a new person changes the version of the album. */
class TagChange(val tags: List<FaceTag>, val album: Album)

/** The people in the photos of an album. Every failure is a [GalleryException]. */
interface PhotoFaces {
    /** Those in most photos first. */
    suspend fun people(albumId: String): List<Person>

    suspend fun person(albumId: String, personId: String): Person

    /** Fails with the code [NAME_TAKEN] when somebody else in the album has the name. */
    suspend fun rename(albumId: String, personId: String, name: String): Person

    /** Puts everything of one person under the name of the other. */
    suspend fun merge(albumId: String, personId: String, into: String): Person

    /** Removes the person from all photos. */
    suspend fun remove(albumId: String, personId: String): Deletion

    suspend fun tags(albumId: String, photoId: String): List<FaceTag>

    /**
     * @param requestId identifies the tag, so that trying again does not add it twice.
     * @param editVersion of the photo on which the area was drawn. Fails when somebody edited it since then.
     */
    suspend fun addTag(
        albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String, editVersion: Int? = null,
    ): TagChange

    /** Leaves whatever is null as it is. */
    suspend fun changeTag(
        albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?, editVersion: Int? = null,
    ): TagChange

    suspend fun removeTag(albumId: String, photoId: String, tagId: String): TagChange

    companion object {
        const val NAME_TAKEN = "name_taken"
    }
}

private val NAME_SPACES = Regex("""[\s\p{Z}]+""")

fun tidyName(name: String): String = NAME_SPACES.replace(Normalizer.normalize(name, Normalizer.Form.NFC), " ").trim()

/** The same name in another case or with other spaces is the same person. */
fun isSamePerson(name: String, other: String): Boolean = tidyName(name).lowercase() == tidyName(other).lowercase()
