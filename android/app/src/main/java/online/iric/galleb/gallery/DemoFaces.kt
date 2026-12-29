package online.iric.galleb.gallery

import java.text.Collator

private val INVISIBLE = Regex("""[\p{Cc}\p{Cf}&&[^\u200C\u200D]]""")

/** Where a stored area is in the picture that members see. An edit can cut it off. */
fun Photo.shown(area: FaceArea?): FaceArea? =
    if (edit == null || area == null) area else edit.shownArea(PhotoSize(width, height), area)

/**
 * The people in the photos of the demo, in memory only. They are kept apart from the photos, so that they stay while a
 * photo is in the recycle bin.
 *
 * @param photoIds the photos that the album shows.
 * @param photo fails unless the album shows the photo.
 */
class DemoFaces(
    private val album: (albumId: String) -> Album,
    private val photoIds: (albumId: String) -> Set<String>,
    private val photo: (albumId: String, photoId: String) -> Photo,
    private val newId: () -> String,
) : PhotoFaces {
    /** @property sharedId the same for one human in several albums, and null for somebody who is in no other. */
    private data class StoredPerson(val id: String, val albumId: String, val name: String, val sharedId: String? = null)

    /** @property area is relative to the unedited photo, so that a revert finds the face again. */
    private data class StoredTag(
        val id: String, val albumId: String, val photoId: String, val personId: String, val area: FaceArea?,
    )

    /** Is told what names changes mean for the recognized faces. */
    interface Follower {
        /** Somebody is about to take the tag away, or to give it another name. */
        fun corrected(photoId: String, tagId: String)

        /** The person of the tag is about to be deleted. */
        fun removed(photoId: String, tagId: String)

        fun merged(personId: String, into: String)
    }

    var follower: Follower? = null

    private var people = emptyList<StoredPerson>()

    /** People who are not the same human, by ID. */
    private var different = emptySet<Set<String>>()

    /** People exist only through their tags. */
    private var tags = emptyList<StoredTag>()
        set(value) {
            field = value
            val tagged = value.map { it.personId }.toSet()
            people = people.filter { it.id in tagged }
            different = different.filter { pair -> tagged.containsAll(pair) }.toSet()
        }

    override suspend fun people(albumId: String): List<Person> {
        album(albumId)
        return people.filter { it.albumId == albumId }.map { describe(it).copy(photoIds = emptyList()) }
            .sortedWith(compareByDescending(Person::photoCount).thenBy(Collator.getInstance(), Person::name))
    }

    override suspend fun person(albumId: String, personId: String): Person = describeConnected(find(albumId, personId))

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
        val connected = groupOf(person).drop(1)
        if (connected.isNotEmpty() && person.sharedId != target.sharedId) connect(groupOf(target), connected)
        follower?.merged(person.id, target.id)
        different = different.map { pair -> pair.map { if (it == person.id) target.id else it }.toSet() }.filter { it.size == 2 }.toSet()
        tags = tags.map { if (it.personId == person.id) it.copy(personId = target.id) else it }
        return describe(target)
    }

    override suspend fun remove(albumId: String, personId: String): Deletion {
        val person = find(albumId, personId)
        for (tag in tags) if (tag.personId == person.id) follower?.removed(tag.photoId, tag.id)
        tags = tags.filter { it.personId != person.id }
        return Deletion()
    }

    override suspend fun tags(albumId: String, photoId: String): List<FaceTag> {
        return tagsOf(photo(albumId, photoId))
    }

    fun peopleIn(photoId: String): List<PersonName> = tags.filter { it.photoId == photoId }.map(::nameOf).distinct()

    fun searchPeopleIn(photoId: String): List<SearchablePerson> = tags.filter { it.photoId == photoId }.map { tag ->
        people.first { it.id == tag.personId }.let { SearchablePerson(it.id, it.name, it.sharedId ?: it.id) }
    }.distinctBy(SearchablePerson::id)

    override suspend fun addTag(
        albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String, editVersion: Int?,
        join: PersonPlace?,
    ): TagChange {
        val photo = photo(albumId, photoId)
        if (area != null) photo.requireVersion(editVersion)
        add(albumId, photoId, name, area?.let { photo.stored(it) }, requestId, join)
        return changeOf(albumId, photoId)
    }

    override suspend fun changeTag(
        albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?, editVersion: Int?,
        join: PersonPlace?,
    ): TagChange {
        val photo = photo(albumId, photoId)
        val tag = tags.find { it.id == tagId } ?: throw GalleryException(Problem.Failed(404, "This tag was removed."))
        // An area that comes back as it was shown keeps its exact place.
        val moved = area?.takeIf { it != photo.shown(tag.area) }
        if (moved != null) photo.requireVersion(editVersion)
        val changed = tag.copy(
            personId = if (name == null) tag.personId else personFor(albumId, name.checked(), join),
            area = moved?.let { photo.stored(it) } ?: tag.area,
        )
        if (changed.personId != tag.personId) follower?.corrected(photoId, tag.id)
        tags = tags.map { if (it == tag) changed else it }
        return changeOf(albumId, photoId)
    }

    override suspend fun removeTag(albumId: String, photoId: String, tagId: String): TagChange {
        photo(albumId, photoId)
        val tag = tags.find { it.id == tagId }
        if (tag != null) follower?.corrected(photoId, tag.id)
        // Mentions without an area are hidden behind this tag and would appear once it is gone.
        if (tag != null) tags = tags.filter {
            it != tag && !(it.photoId == photoId && it.personId == tag.personId && it.area == null)
        }
        return changeOf(albumId, photoId)
    }

    override suspend fun offers(albumId: String, personId: String?): List<Offer> {
        album(albumId)
        val own = personId?.let { groupOf(find(albumId, it)) }
        fun isOffered(person: StoredPerson): Boolean {
            if (person.albumId == albumId || !person.isLive || describe(person).photoCount == 0) return false
            if (own != null) return person !in own
            val group = groupOf(person)
            if (group.any { it.albumId == albumId }) return false
            // The name would belong to somebody who cannot be the same human.
            val namesake = named(albumId, person.name) ?: return true
            val albums = groupOf(namesake).map { it.albumId }
            return group.none { it.albumId in albums }
        }
        val collator = Collator.getInstance()
        return people.filter(::isOffered).groupBy { (it.sharedId ?: it.id) to tidyName(it.name).lowercase() }.values.map { same ->
            val first = same.first()
            Offer(first.albumId, first.id, first.name, same.map { album(it.albumId).title }, describe(first).face)
        }.sortedWith(compareBy(collator, Offer::name).thenBy(collator) { it.albums.first() })
    }

    override suspend fun join(albumId: String, personId: String, other: PersonPlace): Person {
        connect(groupOf(find(albumId, personId)), groupOf(find(other.albumId, other.personId)))
        return describeConnected(find(albumId, personId))
    }

    override suspend fun separate(albumId: String, personId: String): Person {
        val group = groupOf(find(albumId, personId))
        // Two people who are separated leave nobody to be connected with.
        val separated = if (group.size <= 2) group else group.take(1)
        // Otherwise they would be suggested again at once.
        different = different + group.drop(1).map { setOf(group.first().id, it.id) }
        people = people.map { if (it in separated) it.copy(sharedId = null) else it }
        return describeConnected(find(albumId, personId))
    }

    override suspend fun everybody(): Everybody {
        val groups = people.filter { it.isLive }.map(::groupOf).distinctBy { group -> group.map { it.id }.toSet() }
        val listed = groups.map { group ->
            group to group.map { person ->
                describe(person).run { HumanPerson(person.albumId, titleOf(person).orEmpty(), id, name, photoCount, face) }
            }.filter { it.photoCount > 0 }
        }.filter { (_, shown) -> shown.isNotEmpty() }
        fun position(personId: String) = listed.indexOfFirst { (group) -> group.any { it.id == personId } }
        return Everybody(
            humans = listed.map { (group, shown) -> Human(group.map { it.albumId }, shown) },
            different = different.map { it.map(::position) }.filter { (a, b) -> a >= 0 && b >= 0 && a != b },
        )
    }

    override suspend fun different(albumId: String, personId: String, other: PersonPlace) {
        different = different + setOf(setOf(find(albumId, personId).id, find(other.albumId, other.personId).id))
    }

    override suspend fun correct(albumId: String, personId: String, photoIds: List<String>, to: NewName?): List<Correction> {
        val person = find(albumId, personId)
        val here = photoIds(albumId)
        val wrong = tags.filter { it.personId == person.id && it.photoId in here && it.photoId in photoIds }
        val results = photoIds.map { photoId ->
            when {
                photoId !in here -> Correction(photoId, "skipped", Correction.GONE)
                wrong.any { it.photoId == photoId } -> Correction(photoId, "changed")
                else -> Correction(photoId, "skipped", Correction.UNTAGGED)
            }
        }
        val name = to?.name?.checked()
        if (wrong.isEmpty()) return results
        val target = name?.let { personFor(albumId, it, to.join) }
        if (target == person.id) throw GalleryException(Problem.Failed(400, "Choose somebody else."))
        for (tag in visible(wrong)) follower?.corrected(tag.photoId, tag.id)
        tags = if (target == null) tags - wrong.toSet() else tags.map { if (it in wrong) it.copy(personId = target) else it }
        return results
    }

    /** Marks a fictional person in a photo that is not edited. */
    fun addSample(albumId: String, photoId: String, name: String, area: FaceArea?) =
        add(albumId, photoId, name, area?.rounded(), newId())

    fun namesIn(albumId: String): List<PersonName> = people.filter { it.albumId == albumId }.map { PersonName(it.id, it.name) }

    /** The tags of a photo with their places in the photo without edits. */
    fun storedTags(photoId: String): List<FaceTag> =
        visible(tags.filter { it.photoId == photoId }).map { FaceTag(it.id, nameOf(it), it.area) }

    /** Names a recognized face. Its [place] is relative to the photo without edits. */
    fun addRecognized(albumId: String, photoId: String, name: String, place: FaceArea) = add(albumId, photoId, name, place, newId())

    /** For photos that are deleted permanently. */
    fun forget(photoIds: Collection<String>) {
        tags = tags.filter { it.photoId !in photoIds }
    }

    /** An area means nothing on another version of the picture. */
    private fun Photo.requireVersion(expected: Int?) {
        if (expected != null && expected != (editVersion ?: 0)) {
            throw GalleryException(Problem.Failed(412, "Someone else edited this photo. Mark the face again.", PHOTO_EDITED))
        }
    }

    private fun Photo.stored(area: FaceArea): FaceArea = (edit?.sourceArea(PhotoSize(width, height), area) ?: area).rounded()

    /** @param place is relative to the unedited photo. */
    private fun add(albumId: String, photoId: String, name: String, place: FaceArea?, id: String, join: PersonPlace? = null) {
        val checked = name.checked()
        if (tags.any { it.id == id }) return
        val personId = personFor(albumId, checked, join)
        val own = visible(tags.filter { it.photoId == photoId && it.personId == personId })
        if (own.any { place == null || it.area == place }) return
        val unmarked = own.find { it.area == null }
        tags = if (unmarked == null) tags + StoredTag(id, albumId, photoId, personId, place)
        else tags.map { if (it == unmarked) it.copy(area = place) else it }
    }

    private fun named(albumId: String, name: String) =
        people.find { it.albumId == albumId && isSamePerson(it.name, name) }

    /**
     * The ID of the person with this name, who joins the album if necessary. With [join], it is whoever is connected to
     * that person of another album.
     */
    private fun personFor(albumId: String, name: String, join: PersonPlace?): String {
        val other = join?.let { groupOf(find(it.albumId, it.personId)) }
        other?.find { it.albumId == albumId }?.let { return it.id }
        val known = named(albumId, name)
        val person = known ?: StoredPerson(newId(), albumId, name)
        if (known == null) people += person
        if (other != null) {
            try {
                connect(groupOf(person), other)
            } catch (e: GalleryException) {
                if (known == null) people -= person
                throw e
            }
        }
        return person.id
    }

    /** False once the album is deleted. */
    private val StoredPerson.isLive get() = titleOf(this) != null

    private fun titleOf(person: StoredPerson): String? = try {
        album(person.albumId).title
    } catch (_: GalleryException) {
        null
    }

    /** Everybody who is the same human as this person, who comes first. */
    private fun groupOf(person: StoredPerson): List<StoredPerson> = listOf(person) + people.filter {
        it.id != person.id && person.sharedId != null && it.sharedId == person.sharedId && it.isLive
    }

    /** Makes two groups one. Nobody can be two people of the same album. */
    private fun connect(group: List<StoredPerson>, other: List<StoredPerson>) {
        val shared = group.first().sharedId ?: other.first().sharedId
        if (shared != null && group.first().sharedId == other.first().sharedId) return
        val all = group + other
        val twins = all.groupBy { it.albumId }.values.find { it.size > 1 }
        if (twins != null) {
            val (one, two) = twins
            val both = if (one.name == two.name) "two people called “${one.name}”" else "“${one.name}” and “${two.name}”"
            val message = "This would connect $both in the album “${titleOf(one)}”. If they are the same person, merge them there first."
            throw GalleryException(Problem.Failed(409, message, PhotoFaces.CONNECT_CONFLICT))
        }
        val sharedId = shared ?: newId()
        val ids = all.map { it.id }
        people = people.map { if (it.id in ids) it.copy(sharedId = sharedId) else it }
    }

    private fun describeConnected(person: StoredPerson): Person {
        val group = groupOf(person).map { entry ->
            describe(entry).run {
                ConnectedPerson(entry.albumId, titleOf(entry).orEmpty(), id, name, photoCount, face, photoIds, mayChange = true)
            }
        }
        val others = group.drop(1).filter { it.photoCount > 0 }
        val all = group.take(1) + others.sortedWith(compareBy(Collator.getInstance(), ConnectedPerson::albumTitle))
        val best = all.maxBy { entry -> entry.face?.run { area?.run { width * height } ?: 0.0 } ?: -1.0 }
        return describe(person).copy(
            connected = Connected(
                name = all.maxBy { entry -> all.filter { isSamePerson(it.name, entry.name) }.sumOf { it.photoCount } }.name,
                photoCount = all.sumOf { it.photoCount },
                face = best.face?.run { ConnectedFace(best.albumId, photoId, area, editVersion) },
                people = all,
            ),
        )
    }

    private fun find(albumId: String, personId: String): StoredPerson =
        people.find { it.id == personId && it.albumId == albumId }
            ?: throw GalleryException(Problem.Failed(404, "This person is no longer in the album."))

    /** A person marked with an area needs no second mention without one. */
    private fun visible(all: List<StoredTag>) = all.filterIndexed { index, tag ->
        tag.area != null || all.withIndex().none { (at, other) ->
            at != index && other.photoId == tag.photoId && other.personId == tag.personId && (other.area != null || at < index)
        }
    }

    private fun nameOf(tag: StoredTag) = people.first { it.id == tag.personId }.let { PersonName(it.id, it.name) }

    private fun tagsOf(photo: Photo): List<FaceTag> {
        val all = visible(tags.filter { it.photoId == photo.id }).map { tag ->
            val area = photo.shown(tag.area)
            FaceTag(tag.id, nameOf(tag), area, hidden = tag.area != null && area == null)
        }
        // For faces that were cut off, one mention of each person is enough.
        return all.filterIndexed { index, tag ->
            !tag.hidden || all.withIndex().none { (at, other) ->
                at != index && other.person == tag.person && (other.area != null || at < index)
            }
        }
    }

    private fun changeOf(albumId: String, photoId: String) = TagChange(tagsOf(photo(albumId, photoId)), album(albumId))

    private fun describe(person: StoredPerson): Person {
        val shown = photoIds(person.albumId)
        val own = visible(tags.filter { it.personId == person.id && it.photoId in shown })
        val best = own.map { photo(person.albumId, it.photoId).run { FacePhoto(id, shown(it.area), editVersion ?: 0) } }
            .maxByOrNull { it.area?.run { width * height } ?: 0.0 }
        val photoIds = own.map { it.photoId }.distinct()
        return Person(person.id, person.name, photoIds.size, best, photoIds)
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
        val RULES = FaceRules(nameLength = 80, connect = true, compare = true)
    }
}
