package online.iric.galleb.ui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.PHOTO_EDITED
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.TagChange
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.suggestTags
import online.iric.galleb.gallery.tidyName

/**
 * @property tag the one that is being changed, or null for somebody new.
 * @property found the face that a new tag is for, if recognition found it.
 */
data class FaceDraft(
    val tag: FaceTag? = null,
    val name: String = tag?.person?.name.orEmpty(),
    val area: FaceArea? = tag?.area,
    val found: OpenFace? = null,
) {
    /** Whether it is about somebody already, so that leaving it is a step of its own. */
    val isOpen: Boolean get() = tag != null || found != null || isChanged
    val isChanged: Boolean
        get() = when {
            tag != null -> tidyName(name) != tag.person.name || area?.rounded() != tag.area
            found != null -> tidyName(name) != found.person?.name.orEmpty() || area != found.area
            else -> name.isNotBlank() || area != null
        }

    /** The person of another album whom the face looks like, as long as the user keeps that name. */
    val from: HumanPerson? get() = found?.from?.takeIf { isSamePerson(name, it.name) }
}

/** Why something was not done. */
sealed interface FaceRefusal {
    data object NoName : FaceRefusal

    /** The user has to save or cancel the draft first. */
    data object Unsaved : FaceRefusal

    data class Failed(val problem: Problem) : FaceRefusal
}

/** What was done last. The same thing done twice is two notices. */
class FaceNotice(val kind: Kind, val name: String) {
    enum class Kind { Added, Saved, Removed }
}

/** Where a keyboard continues. */
enum class FacePart { Start, Name, Box }

/**
 * The people in the photo that the viewer shows, and the tag that the user is working on.
 *
 * @param onEdited is called when somebody has edited the photo since it was loaded.
 * @param onTags gets the tags of a photo whenever they are loaded or changed.
 * @param connects whether somebody can also be connected with a person of another album.
 * @param onChange gets the latest version of the album.
 */
@Stable
class FaceTagsController(
    private val scope: CoroutineScope,
    private val api: PhotoFaces,
    private val albumId: String,
    private val onEdited: () -> Unit = {},
    private val onTags: (photoId: String, editVersion: Int?, tags: List<FaceTag>) -> Unit = { _, _, _ -> },
    private val connects: () -> Boolean = { false },
    private val onChange: (Album) -> Unit,
) {
    private class Attempt(val content: Any, val requestId: String)

    var photoId by mutableStateOf<String?>(null)
        private set
    var canTag by mutableStateOf(false)
        private set

    /** Null until they are loaded. */
    var tags by mutableStateOf<List<FaceTag>?>(null)
        private set

    /** Why the [tags] could not be loaded. */
    var problem by mutableStateOf<Problem?>(null)
        private set

    /** Stays the same from photo to photo. */
    var showsBoxes by mutableStateOf(false)

    /** Set while the user is tagging people, and empty at first. */
    var draft by mutableStateOf<FaceDraft?>(null)
        private set
    val isTagging: Boolean get() = draft != null
    var isSaving by mutableStateOf(false)
        private set
    var refusal by mutableStateOf<FaceRefusal?>(null)
        private set
    var notice by mutableStateOf<FaceNotice?>(null)
        private set

    /** Null while the photo is not on the screen. */
    var frame by mutableStateOf<PhotoFrame?>(null)
    val isPhotoShown by derivedStateOf { frame != null }

    /** Whoever shows this part gives it the focus and sets this back to null. */
    var wantsFocus by mutableStateOf<FacePart?>(null)

    /** The names in the album, most used first. */
    private var people by mutableStateOf(emptyList<String>())
    private var offers by mutableStateOf(emptyList<Offer>())
    private var loading: Job? = null

    /** Which version of the photo the areas belong to. */
    var editVersion by mutableStateOf<Int?>(null)
        private set
    private var attempt: Attempt? = null

    /** Names of the album that fit what is being typed, without those who are in the photo already. */
    val suggestions: List<String>
        get() {
            val draft = draft ?: return emptyList()
            val present = tags.orEmpty()
            val names = present.map { it.person.name }.distinct().filter { name -> people.none { isSamePerson(it, name) } }
            // Somebody who is only mentioned can still get a box.
            val chosen = present.filter { it.area != null || draft.area == null }.map { it.person.name }
            val own = draft.tag?.person?.name
            return suggestTags(people + names, chosen + listOfNotNull(own), if (tidyName(draft.name) == own) "" else draft.name)
        }

    /** People of other albums who fit what is being typed. */
    val suggestedOffers: List<Offer>
        get() = draft?.let { suggestOffers(offers, it.name, it.tag?.person?.name) }.orEmpty()

    /** Loads the people of a photo. The user keeps tagging when the next photo allows it too. */
    fun show(photoId: String, canTag: Boolean, editVersion: Int? = null) {
        this.canTag = canTag
        if (photoId != this.photoId) {
            this.photoId = photoId
            tags = null
            clear()
            draft = if (isTagging) FaceDraft() else null
        } else if (editVersion != this.editVersion) {
            // The areas belong to the earlier picture. A name that was typed is still right.
            tags = null
            draft = draft?.let { it.copy(tag = it.tag?.copy(area = null), found = null, area = null) }
        }
        this.editVersion = editVersion
        if (!canTag) draft = null
        load()
    }

    /** Forgets everything when the viewer closes. */
    fun close() {
        loading?.cancel()
        photoId = null
        tags = null
        problem = null
        draft = null
        showsBoxes = false
        wantsFocus = null
        clear()
    }

    fun load() {
        val photoId = photoId ?: return
        if (isSaving) return
        problem = null
        loading?.cancel()
        loading = scope.launch {
            try {
                val found = api.tags(albumId, photoId)
                tags = found
                onTags(photoId, editVersion, found)
                draft = draft?.let { current ->
                    val tag = found.find { it.id == current.tag?.id }
                    when {
                        current.found != null -> current
                        !current.isChanged -> FaceDraft(tag)
                        tag != null && current.area == current.tag?.area -> current.copy(tag = tag, area = tag.area)
                        else -> current.copy(tag = tag)
                    }
                }
            } catch (e: GalleryException) {
                problem = e.problem
                if (!e.problem.isTemporary) tags = null
            }
        }
    }

    fun start() {
        if (!canTag || tags == null || isTagging) return
        clear()
        draft = FaceDraft()
        loadNames()
    }

    private fun loadNames() {
        scope.launch {
            try {
                people = api.people(albumId).map { it.name }
            } catch (_: GalleryException) {
                // They are only suggestions.
            }
        }
        loadOffers()
    }

    private fun loadOffers() {
        if (!connects()) return
        scope.launch {
            offers = try {
                api.offers(albumId)
            } catch (_: GalleryException) {
                emptyList()
            }
        }
    }

    fun stop() {
        if (!release()) return
        clear()
        draft = null
    }

    /** Whether nothing would get lost now. Tells the user otherwise. */
    fun release(): Boolean {
        if (isSaving) return false
        if (draft?.isChanged != true) return true
        notice = null
        refusal = FaceRefusal.Unsaved
        return false
    }

    /** Leaves the tag first, and then the editor. */
    fun back() {
        val current = draft ?: return
        if (current.isOpen) cancel() else stop()
    }

    fun cancel() {
        if (isSaving) return
        clear()
        draft = FaceDraft()
    }

    /** @return whether the user can change this tag now. */
    fun select(tag: FaceTag): Boolean {
        if (!isTagging || !release()) return false
        clear()
        draft = FaceDraft(tag)
        return true
    }

    /** Starts a tag for a face that recognition found, with the name that it may have. */
    fun select(face: OpenFace): Boolean {
        if (!canTag || tags == null || !release()) return false
        if (!isTagging) loadNames()
        clear()
        draft = FaceDraft(null, face.person?.name.orEmpty(), face.area, face)
        return true
    }

    fun rename(name: String) = change { it.copy(name = name) }

    fun place(area: FaceArea) = change { it.copy(area = area) }

    fun addBox() {
        frame?.let { place(it.newBox()) }
    }

    /** Takes back a movement that did not end. */
    fun restore(earlier: FaceDraft) = change { earlier }

    /** Saves the name of an offer, and connects the person with the one of the other album. */
    fun choose(offer: Offer) {
        if (draft == null || isSaving) return
        rename(offer.name)
        save(offer.place)
    }

    fun save(offer: PersonPlace? = null) {
        val photoId = photoId ?: return
        val current = draft ?: return
        if (isSaving) return
        val join = offer ?: current.from?.place
        clear()
        val name = tidyName(current.name)
        if (name.isEmpty()) {
            refusal = FaceRefusal.NoName
            return
        }
        val tag = current.tag
        if (tag != null && !current.isChanged && join == null) {
            draft = FaceDraft()
            return
        }
        val area = current.area?.rounded()
        if (tag != null) {
            write(FaceNotice.Kind.Saved, name, join) {
                api.changeTag(
                    albumId, photoId, tag.id,
                    name.takeIf { it != tag.person.name || join != null },
                    area.takeIf { it != tag.area },
                    editVersion,
                    join,
                )
            }
            return
        }
        // The gallery may have saved the tag even though its answer got lost.
        val content = listOf(photoId, name, area, editVersion, join)
        val sent = attempt?.takeIf { it.content == content } ?: Attempt(content, UUID.randomUUID().toString())
        attempt = sent
        write(FaceNotice.Kind.Added, name, join) {
            api.addTag(albumId, photoId, name, area, sent.requestId, editVersion, join).also { attempt = null }
        }
    }

    fun remove() {
        val photoId = photoId ?: return
        val tag = draft?.tag ?: return
        if (isSaving) return
        clear()
        write(FaceNotice.Kind.Removed, tag.person.name) { api.removeTag(albumId, photoId, tag.id) }
    }

    private fun change(change: (FaceDraft) -> FaceDraft) {
        val current = draft ?: return
        if (isSaving) return
        clear()
        draft = change(current)
    }

    private fun write(kind: FaceNotice.Kind, name: String, join: PersonPlace? = null, request: suspend () -> TagChange) {
        loading?.cancel()
        isSaving = true
        val shown = photoId
        val version = editVersion
        scope.launch {
            var isOutdated = false
            try {
                val change = request()
                if (shown != null) onTags(shown, version, change.tags)
                if (photoId == shown) {
                    tags = change.tags
                    problem = null
                    if (isTagging) draft = FaceDraft()
                    // The album may already know the person in another spelling.
                    val known = change.tags.map { it.person.name }.find { isSamePerson(it, name) }
                    notice = FaceNotice(kind, known ?: name)
                }
                onChange(change.album)
                // Somebody who is connected now may be offered in a different way.
                if (join != null) loadOffers()
            } catch (e: GalleryException) {
                if (photoId == shown) refusal = FaceRefusal.Failed(e.problem)
                val failed = e.problem as? Problem.Failed
                // The areas of the new picture come together with it.
                if (failed?.code == PHOTO_EDITED) onEdited() else isOutdated = failed?.status != 400
            } finally {
                isSaving = false
            }
            // Another photo had to wait.
            if (isOutdated || photoId != shown) load()
        }
    }

    private fun clear() {
        refusal = null
        notice = null
    }
}
