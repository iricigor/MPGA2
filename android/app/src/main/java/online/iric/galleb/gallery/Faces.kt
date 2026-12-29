package online.iric.galleb.gallery

import java.text.Normalizer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * What members of an album can do with the people in its photos.
 *
 * @property connect whether people can be connected across albums, and Contributors can name the people in all photos.
 * @property compare whether the service lists people of all albums and remembers who is not the same person, which
 * suggestions across albums need.
 */
@Serializable
data class FaceRules(val nameLength: Int, val connect: Boolean = false, val compare: Boolean = false)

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
 * @property photoIds only known after asking for this person. The same goes for [connected].
 */
@Serializable
data class Person(
    val id: String,
    val name: String,
    val photoCount: Int,
    val face: FacePhoto? = null,
    val photoIds: List<String> = emptyList(),
    val connected: Connected? = null,
)

/** A person of one album. */
@Serializable
data class PersonPlace(val albumId: String, val personId: String)

/** The face of somebody who may be in another album. */
@Serializable
data class ConnectedFace(val albumId: String, val photoId: String, val area: FaceArea? = null, val editVersion: Int = 0)

/**
 * One human in all albums that the user can open.
 *
 * @property name the one used in most photos.
 * @property people never empty. The person whom the user asked for comes first.
 */
@Serializable
data class Connected(val name: String, val photoCount: Int, val face: ConnectedFace? = null, val people: List<ConnectedPerson>)

/** @property mayChange whether the user may name people in this album. */
@Serializable
data class ConnectedPerson(
    val albumId: String,
    val albumTitle: String,
    val id: String,
    val name: String,
    val photoCount: Int,
    val face: FacePhoto? = null,
    val photoIds: List<String> = emptyList(),
    val mayChange: Boolean = false,
) {
    val place get() = PersonPlace(albumId, id)
}

/**
 * Somebody of other albums who can be connected.
 *
 * @property albumId the album of [personId] and [face].
 * @property albums the titles of all albums with this person.
 */
@Serializable
data class Offer(val albumId: String, val personId: String, val name: String, val albums: List<String>, val face: FacePhoto? = null) {
    val place get() = PersonPlace(albumId, personId)
}

/** Somebody in one of several albums. */
@Serializable
data class HumanPerson(
    val albumId: String, val albumTitle: String, val id: String, val name: String, val photoCount: Int, val face: FacePhoto? = null,
) {
    val place get() = PersonPlace(albumId, id)
}

/**
 * The same human in all albums, for somebody who may connect them with others.
 *
 * @property albumIds includes albums where all their photos are in the recycle bin.
 * @property people those with photos on show, at least one.
 */
@Serializable
data class Human(val albumIds: List<String>, val people: List<HumanPerson>) {
    /** Who stands for them in other albums: the person with the most photos. */
    val main get() = people.maxBy(HumanPerson::photoCount)
}

/** @property different pairs who are not the same person, according to somebody; positions in [humans]. */
@Serializable
data class Everybody(@SerialName("items") val humans: List<Human> = emptyList(), val different: List<List<Int>> = emptyList())

/** @property join the person of another album who this is, too. */
@Serializable
data class NewName(val name: String, val join: PersonPlace? = null)

/** What became of one photo when the user corrected who is in it. */
@Serializable
data class Correction(val photoId: String, val status: String, val reason: String? = null) {
    val isChanged get() = status == "changed"

    companion object {
        const val GONE = "gone"
        const val UNTAGGED = "untagged"
    }
}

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
     * @param join connects the tagged person with this one of another album.
     */
    suspend fun addTag(
        albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String, editVersion: Int? = null,
        join: PersonPlace? = null,
    ): TagChange

    /**
     * Leaves whatever is null as it is.
     *
     * @param join needs a [name].
     */
    suspend fun changeTag(
        albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?, editVersion: Int? = null,
        join: PersonPlace? = null,
    ): TagChange

    suspend fun removeTag(albumId: String, photoId: String, tagId: String): TagChange

    /**
     * People of other albums who can be connected.
     *
     * @param personId the person to connect them with, or null for somebody who gets tagged in the album.
     */
    suspend fun offers(albumId: String, personId: String? = null): List<Offer>

    /** Connects a person with one of another album, and everybody who is connected to either. */
    suspend fun join(albumId: String, personId: String, other: PersonPlace): Person

    /** Separates a person from the same human in other albums. */
    suspend fun separate(albumId: String, personId: String): Person

    /** Everybody whom the user may connect with others, from all albums. */
    suspend fun everybody(): Everybody

    /** Remembers that two people are not the same human, so that nobody is asked again. They can still be connected. */
    suspend fun different(albumId: String, personId: String, other: PersonPlace)

    /**
     * Takes a person off photos of the album, or gives the faces to somebody else.
     *
     * @param photoIds at most [CORRECTION_LIMIT].
     * @param to null when it is nobody in particular.
     */
    suspend fun correct(albumId: String, personId: String, photoIds: List<String>, to: NewName?): List<Correction>

    companion object {
        const val NAME_TAKEN = "name_taken"
        const val CONNECT_CONFLICT = "connect_conflict"
        const val CORRECTION_LIMIT = 50
    }
}

private val NAME_SPACES = Regex("""[\s\p{Z}]+""")

fun tidyName(name: String): String = NAME_SPACES.replace(Normalizer.normalize(name, Normalizer.Form.NFC), " ").trim()

/** The same name in another case or with other spaces is the same person. */
fun isSamePerson(name: String, other: String): Boolean = tidyName(name).lowercase() == tidyName(other).lowercase()
