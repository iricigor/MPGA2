package online.iric.galleb.gallery

import java.text.Collator

private val INVISIBLE = Regex("""[\p{Cc}\p{Cf}&&[^\u200C\u200D]]""")

/**
 * The people in the photos of the demo, in memory only. They are kept apart from the photos, so that they stay while a
 * photo is in the recycle bin.
 *
 * @param photoIds the photos that the album shows.
 * @param requirePhoto fails unless the album shows the photo.
 */
class DemoFaces(
    private val album: (albumId: String) -> Album,
    private val photoIds: (albumId: String) -> Set<String>,
    private val requirePhoto: (albumId: String, photoId: String) -> Unit,
    private val newId: () -> String,
) : PhotoFaces {
    private data class StoredPerson(val id: String, val albumId: String, val name: String)

    private data class StoredTag(
        val id: String, val albumId: String, val photoId: String, val personId: String, val area: FaceArea?,
    )

    private var people = emptyList<StoredPerson>()

    /** People exist only through their tags. */
    private var tags = emptyList<StoredTag>()
        set(value) {
            field = value
            val tagged = value.map { it.personId }.toSet()
            people = people.filter { it.id in tagged }
        }

    override suspend fun people(albumId: String): List<Person> {
        album(albumId)
        return people.filter { it.albumId == albumId }.map { describe(it).copy(photoIds = emptyList()) }
            .sortedWith(compareByDescending(Person::photoCount).thenBy(Collator.getInstance(), Person::name))
    }

    override suspend fun person(albumId: String, personId: String): Person = describe(find(albumId, personId))

    override suspend fun rename(albumId: String, personId: String, name: String): Person {
        val person = find(albumId, personId)
        val checked = name.checked()
        val other = named(albumId, checked)
        if (other != null && other != person) {
            val message = "“${other.name}” is already a person in this album. Merge the two people instead."
            throw GalleryException(Problem.Failed(409, message, PhotoFaces.NAME_TAKEN))
        }
        val renamed = person.copy(name = checked)
        people = people.map { if (it == person) renamed else it }
        return describe(renamed)
    }

    override suspend fun merge(albumId: String, personId: String, into: String): Person {
        val person = find(albumId, personId)
        val target = find(albumId, into)
        tags = tags.map { if (it.personId == person.id) it.copy(personId = target.id) else it }
        return describe(target)
    }

    override suspend fun remove(albumId: String, personId: String): Deletion {
        val person = find(albumId, personId)
        tags = tags.filter { it.personId != person.id }
        return Deletion()
    }

    override suspend fun tags(albumId: String, photoId: String): List<FaceTag> {
        requirePhoto(albumId, photoId)
        return tagsOf(photoId)
    }

    fun peopleIn(photoId: String): List<PersonName> = tagsOf(photoId).map(FaceTag::person).distinct()

    override suspend fun addTag(
        albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String,
    ): TagChange {
        requirePhoto(albumId, photoId)
        add(albumId, photoId, name, area, requestId)
        return changeOf(albumId, photoId)
    }

    override suspend fun changeTag(
        albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?,
    ): TagChange {
        requirePhoto(albumId, photoId)
        val tag = tags.find { it.id == tagId } ?: throw GalleryException(Problem.Failed(404, "This tag was removed."))
        val changed = tag.copy(
            personId = if (name == null) tag.personId else personFor(albumId, name.checked()),
            area = area?.rounded() ?: tag.area,
        )
        tags = tags.map { if (it == tag) changed else it }
        return changeOf(albumId, photoId)
    }

    override suspend fun removeTag(albumId: String, photoId: String, tagId: String): TagChange {
        requirePhoto(albumId, photoId)
        val tag = tags.find { it.id == tagId }
        // Mentions without an area are hidden behind this tag and would appear once it is gone.
        if (tag != null) tags = tags.filter {
            it != tag && !(it.photoId == photoId && it.personId == tag.personId && it.area == null)
        }
        return changeOf(albumId, photoId)
    }

    /** Marks a fictional person. */
    fun addSample(albumId: String, photoId: String, name: String, area: FaceArea?) =
        add(albumId, photoId, name, area, newId())

    /** For photos that are deleted permanently. */
    fun forget(photoIds: Collection<String>) {
        tags = tags.filter { it.photoId !in photoIds }
    }

    private fun add(albumId: String, photoId: String, name: String, area: FaceArea?, id: String) {
        val checked = name.checked()
        val place = area?.rounded()
        if (tags.any { it.id == id }) return
        val personId = personFor(albumId, checked)
        val own = visible(tags.filter { it.photoId == photoId && it.personId == personId })
        if (own.any { place == null || it.area == place }) return
        val unmarked = own.find { it.area == null }
        tags = if (unmarked == null) tags + StoredTag(id, albumId, photoId, personId, place)
        else tags.map { if (it == unmarked) it.copy(area = place) else it }
    }

    private fun named(albumId: String, name: String) =
        people.find { it.albumId == albumId && isSamePerson(it.name, name) }

    /** The ID of the person with this name, who joins the album if necessary. */
    private fun personFor(albumId: String, name: String): String =
        named(albumId, name)?.id ?: StoredPerson(newId(), albumId, name).also { people += it }.id

    private fun find(albumId: String, personId: String): StoredPerson =
        people.find { it.id == personId && it.albumId == albumId }
            ?: throw GalleryException(Problem.Failed(404, "This person is no longer in the album."))

    /** A person marked with an area needs no second mention without one. */
    private fun visible(all: List<StoredTag>) = all.filterIndexed { index, tag ->
        tag.area != null || all.withIndex().none { (at, other) ->
            at != index && other.photoId == tag.photoId && other.personId == tag.personId && (other.area != null || at < index)
        }
    }

    private fun tagsOf(photoId: String): List<FaceTag> = visible(tags.filter { it.photoId == photoId }).map { tag ->
        val person = people.first { it.id == tag.personId }
        FaceTag(tag.id, PersonName(person.id, person.name), tag.area)
    }

    private fun changeOf(albumId: String, photoId: String) = TagChange(tagsOf(photoId), album(albumId))

    private fun describe(person: StoredPerson): Person {
        val shown = photoIds(person.albumId)
        val own = visible(tags.filter { it.personId == person.id && it.photoId in shown })
        val best = own.maxByOrNull { it.area?.run { width * height } ?: 0.0 }
        val photoIds = own.map { it.photoId }.distinct()
        return Person(person.id, person.name, photoIds.size, best?.let { FacePhoto(it.photoId, it.area) }, photoIds)
    }

    private fun String.checked(): String {
        val checked = tidyName(this)
        if (checked.isEmpty() || checked.length > RULES.nameLength || INVISIBLE.containsMatchIn(checked)) {
            throw GalleryException(Problem.Failed(400, "Enter a name of up to ${RULES.nameLength} characters."))
        }
        return checked
    }

    companion object {
        /** The same as in the gallery service. */
        val RULES = FaceRules(nameLength = 80)
    }
}
