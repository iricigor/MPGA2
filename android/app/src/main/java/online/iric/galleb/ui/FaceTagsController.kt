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
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.TagChange
import online.iric.galleb.gallery.isSamePerson
import online.iric.galleb.gallery.suggestTags
import online.iric.galleb.gallery.tidyName

/** @property tag the one that is being changed, or null for somebody new. */
data class FaceDraft(
    val tag: FaceTag? = null,
    val name: String = tag?.person?.name.orEmpty(),
    val area: FaceArea? = tag?.area,
) {
    val isChanged: Boolean
        get() = if (tag == null) name.isNotBlank() || area != null
        else tidyName(name) != tag.person.name || area?.rounded() != tag.area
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
 * @param onChange gets the latest version of the album.
 */
@Stable
class FaceTagsController(
    private val scope: CoroutineScope,
    private val api: PhotoFaces,
    private val albumId: String,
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
    private var loading: Job? = null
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

    /** Loads the people of a photo. The user keeps tagging when the next photo allows it too. */
    fun show(photoId: String, canTag: Boolean) {
        this.canTag = canTag
        if (photoId != this.photoId) {
            this.photoId = photoId
            tags = null
            clear()
            draft = if (isTagging) FaceDraft() else null
        }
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
                draft = draft?.let { current ->
                    val tag = found.find { it.id == current.tag?.id }
                    if (current.isChanged) current.copy(tag = tag) else FaceDraft(tag)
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
        scope.launch {
            try {
                people = api.people(albumId).map { it.name }
            } catch (_: GalleryException) {
                // They are only suggestions.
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
        if (current.tag != null || current.isChanged) cancel() else stop()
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

    fun rename(name: String) = change { it.copy(name = name) }

    fun place(area: FaceArea) = change { it.copy(area = area) }

    fun addBox() {
        frame?.let { place(it.newBox()) }
    }

    /** Takes back a movement that did not end. */
    fun restore(earlier: FaceDraft) = change { earlier }

    fun save() {
        val photoId = photoId ?: return
        val current = draft ?: return
        if (isSaving) return
        clear()
        val name = tidyName(current.name)
        if (name.isEmpty()) {
            refusal = FaceRefusal.NoName
            return
        }
        if (!current.isChanged) {
            draft = FaceDraft()
            return
        }
        val area = current.area?.rounded()
        val tag = current.tag
        if (tag != null) {
            write(FaceNotice.Kind.Saved, name) {
                api.changeTag(
                    albumId, photoId, tag.id,
                    name.takeIf { it != tag.person.name },
                    area.takeIf { it != tag.area },
                )
            }
            return
        }
        // The gallery may have saved the tag even though its answer got lost.
        val content = listOf(photoId, name, area)
        val sent = attempt?.takeIf { it.content == content } ?: Attempt(content, UUID.randomUUID().toString())
        attempt = sent
        write(FaceNotice.Kind.Added, name) {
            api.addTag(albumId, photoId, name, area, sent.requestId).also { attempt = null }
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

    private fun write(kind: FaceNotice.Kind, name: String, request: suspend () -> TagChange) {
        loading?.cancel()
        isSaving = true
        val shown = photoId
        scope.launch {
            var isOutdated = false
            try {
                val change = request()
                if (photoId == shown) {
                    tags = change.tags
                    problem = null
                    if (isTagging) draft = FaceDraft()
                    // The album may already know the person in another spelling.
                    val known = change.tags.map { it.person.name }.find { isSamePerson(it, name) }
                    notice = FaceNotice(kind, known ?: name)
                }
                onChange(change.album)
            } catch (e: GalleryException) {
                if (photoId == shown) refusal = FaceRefusal.Failed(e.problem)
                isOutdated = (e.problem as? Problem.Failed)?.status != 400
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
