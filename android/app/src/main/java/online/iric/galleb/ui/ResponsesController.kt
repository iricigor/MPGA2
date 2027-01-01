package online.iric.galleb.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoComment
import online.iric.galleb.gallery.PhotoResponses
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Reaction
import online.iric.galleb.gallery.Reactions
import online.iric.galleb.gallery.Uploader

/** What members did with one photo, and what the user is writing about it, while its album is open. */
class ResponsesController(val reactions: ReactionsController, val comments: CommentsController) {
    fun load() {
        reactions.load()
        comments.load()
    }
}

/** @param onCount learns how many reactions there are, and whether the user has just changed that. */
class ReactionsController(
    private val scope: CoroutineScope,
    private val api: PhotoResponses,
    private val albumId: String,
    private val photoId: String,
    private val onCount: (count: Int, isByUser: Boolean) -> Unit,
) {
    var reactions by mutableStateOf<Reactions?>(null)
        private set
    var problem by mutableStateOf<Problem?>(null)
        private set

    /** Whether the [problem] is that a choice was not saved, rather than that nothing was loaded. */
    var isRefused by mutableStateOf(false)
        private set
    private var loading: Job? = null
    private var isSaving = false

    fun load() {
        if (isSaving) return
        problem = null
        loading?.cancel()
        loading = scope.launch {
            try {
                show(api.reactions(albumId, photoId), isByUser = false)
            } catch (e: GalleryException) {
                fail(e.problem, isRefused = false)
            }
        }
    }

    /** Shows the choice at once. Choosing the same reaction again removes it. */
    fun choose(reaction: String) {
        val before = reactions
        if (before == null || isSaving) return
        isSaving = true
        problem = null
        loading?.cancel()
        val mine = reaction.takeIf { it != before.mine }
        val others = before.items.filter { it.person?.isSelf != true }
        reactions = Reactions(mine, others + listOfNotNull(mine).map { Reaction(it, Uploader("", "", isSelf = true)) })
        scope.launch {
            try {
                show(api.react(albumId, photoId, mine), isByUser = true)
            } catch (e: GalleryException) {
                reactions = before
                fail(e.problem, isRefused = true)
            } finally {
                isSaving = false
            }
        }
    }

    private fun show(loaded: Reactions, isByUser: Boolean) {
        reactions = loaded
        onCount(loaded.items.size, isByUser)
    }

    private fun fail(problem: Problem, isRefused: Boolean) {
        this.isRefused = isRefused
        this.problem = problem
    }
}

/** Why a comment was not saved or deleted. */
sealed interface Refusal {
    /** The comment that was to be changed, or null for a new one. */
    val commentId: String?

    data class Empty(override val commentId: String?) : Refusal

    data class TooLong(override val commentId: String?) : Refusal

    data class Failed(override val commentId: String?, val problem: Problem) : Refusal
}

/** What was done last. */
sealed interface CommentNotice {
    data object Posted : CommentNotice

    data class Saved(val commentId: String) : CommentNotice

    data object Deleted : CommentNotice
}

/** @param onCount learns how the number of comments changes, and whether the user has just changed it. */
class CommentsController(
    private val scope: CoroutineScope,
    private val api: PhotoResponses,
    private val albumId: String,
    private val photoId: String,
    private val onCount: (change: (Int) -> Int, isByUser: Boolean) -> Unit,
) {
    private class Attempt(val text: String, val requestId: String)

    /** The oldest first, or null until they are loaded. */
    var items by mutableStateOf<List<PhotoComment>?>(null)
        private set

    /** What the user wrote while older comments are still to be loaded, which come between the [items] and these. */
    var added by mutableStateOf(emptyList<PhotoComment>())
        private set
    var hasMore by mutableStateOf(false)
        private set
    var isLoading by mutableStateOf(false)
        private set
    var problem by mutableStateOf<Problem?>(null)
        private set

    /** The new comment that the user is writing. */
    var draft by mutableStateOf("")
    private val _edits = mutableStateMapOf<String, String>()

    /** The new texts of the comments that the user is changing, by comment ID. */
    val edits: Map<String, String> = _edits

    /** Whether the user has written something that isn't saved. */
    val isWriting get() = draft.isNotBlank() || edits.isNotEmpty()
    var isSaving by mutableStateOf(false)
        private set
    var refusal by mutableStateOf<Refusal?>(null)
        private set
    var notice by mutableStateOf<CommentNotice?>(null)
        private set
    private var loading: Job? = null
    private var from: String? = null
    private var next: String? = null
    private var attempt: Attempt? = null

    /** Starts again with the oldest comments. */
    fun load() {
        clear()
        added = emptyList()
        fetch(null)
    }

    fun loadMore() {
        next?.let(::fetch)
    }

    fun retry() = fetch(from)

    fun find(commentId: String): PhotoComment? = (items.orEmpty() + added).find { it.id == commentId }

    /** Forgets how the last change went, before another one. */
    fun clear() {
        refusal = null
        notice = null
    }

    fun edit(comment: PhotoComment) {
        clear()
        _edits[comment.id] = comment.text
    }

    fun changeEdit(commentId: String, text: String) {
        _edits[commentId] = text
    }

    fun cancelEdit(commentId: String) {
        clear()
        _edits -= commentId
    }

    fun post(limit: Int) {
        val text = draft.trim()
        if (isSaving || !accepts(text, null, limit)) return
        // The gallery may have saved the comment even though its answer got lost.
        val current = attempt?.takeIf { it.text == text } ?: Attempt(text, UUID.randomUUID().toString())
        attempt = current
        save(null, CommentNotice.Posted) {
            val comment = api.addComment(albumId, photoId, text, current.requestId)
            attempt = null
            if (draft.trim() == text) draft = ""
            if (find(comment.id) == null) {
                if (items == null || hasMore) added += comment else items = items.orEmpty() + comment
                onCount({ it + 1 }, true)
            }
        }
    }

    fun saveEdit(commentId: String, limit: Int) {
        val text = _edits[commentId]?.trim() ?: return
        if (isSaving || !accepts(text, commentId, limit)) return
        save(commentId, CommentNotice.Saved(commentId)) {
            val comment = api.editComment(albumId, photoId, commentId, text)
            if (_edits[commentId]?.trim() == text) _edits -= commentId
            replace(commentId, comment)
        }
    }

    fun delete(commentId: String, onDeleted: () -> Unit = {}) {
        if (isSaving) return
        save(commentId, CommentNotice.Deleted) {
            api.deleteComment(albumId, photoId, commentId)
            _edits -= commentId
            if (find(commentId) != null) {
                replace(commentId, null)
                onCount({ (it - 1).coerceAtLeast(0) }, true)
            }
            onDeleted()
        }
    }

    private fun fetch(cursor: String?) {
        from = cursor
        isLoading = true
        problem = null
        loading?.cancel()
        loading = scope.launch {
            try {
                val page = api.comments(albumId, photoId, cursor)
                val known = if (cursor == null) page.items else items.orEmpty() + page.items
                next = page.cursor
                hasMore = next != null
                items = (if (hasMore) known else known + added).distinctBy { it.id }.sortedBy { it.id }
                added = if (hasMore) added.filter { new -> known.none { it.id == new.id } } else emptyList()
                if (cursor == null && !hasMore) items?.size?.let { size -> onCount({ size }, false) }
                isLoading = false
            } catch (e: GalleryException) {
                problem = e.problem
                isLoading = false
            }
        }
    }

    private fun accepts(text: String, commentId: String?, limit: Int): Boolean {
        clear()
        refusal = when {
            text.isEmpty() -> Refusal.Empty(commentId)
            text.length > limit -> Refusal.TooLong(commentId)
            else -> null
        }
        return refusal == null
    }

    private fun save(commentId: String?, done: CommentNotice, change: suspend () -> Unit) {
        clear()
        isSaving = true
        scope.launch {
            try {
                change()
                notice = done
                // What is being loaded may be from before the change.
                if (isLoading) fetch(from)
            } catch (e: GalleryException) {
                refusal = Refusal.Failed(commentId, e.problem)
            } finally {
                isSaving = false
            }
        }
    }

    private fun replace(commentId: String, comment: PhotoComment?) {
        val change = { list: List<PhotoComment> -> list.mapNotNull { if (it.id == commentId) comment else it } }
        items = items?.let(change)
        added = change(added)
    }
}