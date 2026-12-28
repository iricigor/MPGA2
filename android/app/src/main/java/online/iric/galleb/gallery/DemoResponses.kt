package online.iric.galleb.gallery

import java.time.Instant

/** Something that a fictional person of the demo wrote. */
class SampleComment(val author: Uploader, val text: String, val createdAt: String)

/**
 * The reactions and comments of the demo, in memory only. They are kept apart from the photos, so that they stay
 * while a photo is in the recycle bin.
 *
 * @param requirePhoto fails unless the album shows the photo.
 */
class DemoResponses(
    private val self: Uploader,
    private val requirePhoto: (albumId: String, photoId: String) -> Unit,
) : PhotoResponses {
    private class StoredComment(val requestId: String, val comment: PhotoComment)

    private val reactions = mutableMapOf<String, List<Reaction>>()
    private val comments = mutableMapOf<String, List<StoredComment>>()
    private var written = 0

    override suspend fun reactions(albumId: String, photoId: String): Reactions {
        requirePhoto(albumId, photoId)
        return reactionsTo(photoId)
    }

    override suspend fun react(albumId: String, photoId: String, reaction: String?): Reactions {
        requirePhoto(albumId, photoId)
        if (reaction != null && reaction !in RULES.reactions) reject("Choose one of the reactions.")
        react(photoId, self, reaction)
        return reactionsTo(photoId)
    }

    override suspend fun comments(albumId: String, photoId: String, cursor: String?): CommentPage {
        requirePhoto(albumId, photoId)
        val items = commentsOn(photoId).map { it.comment }.filter { it.id > cursor.orEmpty() }
        val page = items.take(PAGE_SIZE)
        return CommentPage(page, if (items.size > page.size) page.last().id else null)
    }

    override suspend fun addComment(albumId: String, photoId: String, text: String, requestId: String): PhotoComment {
        requirePhoto(albumId, photoId)
        return commentsOn(photoId).find { it.requestId == requestId }?.comment
            ?: add(photoId, requestId, SampleComment(self, text.checked(), Instant.now().toString()))
    }

    override suspend fun editComment(albumId: String, photoId: String, commentId: String, text: String): PhotoComment {
        requirePhoto(albumId, photoId)
        val stored = commentsOn(photoId).find { it.comment.id == commentId }
            ?: throw GalleryException(Problem.Failed(404, "This comment was deleted."))
        if (!stored.comment.canEdit) {
            throw GalleryException(Problem.Failed(403, "You can edit only your own comments."))
        }
        val checked = text.checked()
        if (checked == stored.comment.text) return stored.comment
        val edited = stored.comment.copy(text = checked, editedAt = Instant.now().toString())
        comments[photoId] = commentsOn(photoId).map {
            if (it === stored) StoredComment(it.requestId, edited) else it
        }
        return edited
    }

    /** The user is an Admin of every album in the demo, who can delete any comment. */
    override suspend fun deleteComment(albumId: String, photoId: String, commentId: String) {
        requirePhoto(albumId, photoId)
        comments[photoId] = commentsOn(photoId).filter { it.comment.id != commentId }
    }

    /** Adds what fictional people think about a photo. */
    fun addSamples(photoId: String, reactions: List<Reaction>, comments: List<SampleComment>) {
        reactions.forEach { react(photoId, it.person!!, it.reaction) }
        comments.forEach { add(photoId, requestId = "sample-$written", it) }
    }

    fun counted(photo: Photo): Photo =
        photo.copy(reactionCount = reactions[photo.id].orEmpty().size, commentCount = commentsOn(photo.id).size)

    /** For photos that are deleted permanently. */
    fun forget(photoIds: Collection<String>) {
        reactions -= photoIds.toSet()
        comments -= photoIds.toSet()
    }

    private fun reactionsTo(photoId: String): Reactions {
        val items = reactions[photoId].orEmpty()
        return Reactions(items.find { it.person?.isSelf == true }?.reaction, items)
    }

    private fun react(photoId: String, person: Uploader, reaction: String?) {
        val others = reactions[photoId].orEmpty().filter { it.person?.id != person.id }
        reactions[photoId] = if (reaction == null) others else others + Reaction(reaction, person)
    }

    private fun commentsOn(photoId: String) = comments[photoId].orEmpty()

    private fun add(photoId: String, requestId: String, new: SampleComment): PhotoComment {
        val comment = PhotoComment(
            id = (++written).toString().padStart(8, '0'), new.text, new.createdAt,
            author = new.author, canEdit = new.author.isSelf, canDelete = true,
        )
        comments[photoId] = commentsOn(photoId) + StoredComment(requestId, comment)
        return comment
    }

    private fun String.checked(): String {
        val checked = trim()
        if (checked.isEmpty() || checked.length > RULES.commentLength) {
            reject("Enter a comment of up to ${RULES.commentLength} characters.")
        }
        return checked
    }

    private fun reject(message: String): Nothing = throw GalleryException(Problem.Failed(400, message))

    companion object {
        /** The same as in the gallery service. */
        val RULES = ResponseRules(listOf("❤️", "😂", "😮", "👏", "🎉", "😢"), commentLength = 1000)

        private const val PAGE_SIZE = 20
    }
}
