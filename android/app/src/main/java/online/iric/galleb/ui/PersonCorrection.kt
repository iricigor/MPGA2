package online.iric.galleb.ui

import android.content.res.Resources
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.ConnectedPerson
import online.iric.galleb.gallery.Correction
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.NewName
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.PhotoFaces.Companion.CORRECTION_LIMIT
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.canEdit

/** Why somebody is still tagged in a photo, or was not there to begin with. */
sealed interface NotCorrected {
    data class Forbidden(val albumTitle: String) : NotCorrected
    data object Untagged : NotCorrected
    data object Gone : NotCorrected
    data object Impossible : NotCorrected
    data class Failed(val problem: Problem) : NotCorrected
}

/**
 * @property left how many photos did not change, by reason.
 * @property next where the human still has photos, or null when there are none left.
 */
class CorrectionResult(val changed: Set<String>, val left: Map<NotCorrected, Int>, val next: ConnectedPerson?)

/** The same human in every album that the user can open. [album] is the one of this person. */
fun Person.parts(album: Album): List<ConnectedPerson> = connected?.people
    ?: listOf(ConnectedPerson(album.id, album.title, id, name, photoCount, face, photoIds, album.details?.role?.canEdit == true))

/**
 * Takes a person off photos, or gives their faces to somebody else, one album after the other.
 *
 * @param to null when it is nobody in particular.
 * @throws GalleryException when nothing changed because of a problem.
 */
suspend fun correctPhotos(faces: PhotoFaces, parts: List<ConnectedPerson>, photoIds: Set<String>, to: NewName?): CorrectionResult {
    val changed = mutableSetOf<String>()
    val left = mutableMapOf<NotCorrected, Int>()
    fun leave(reason: NotCorrected, count: Int = 1) = left.merge(reason, count, Int::plus)
    var failure: GalleryException? = null
    for (part in parts) {
        val wanted = part.photoIds.filter { it in photoIds }
        if (wanted.isEmpty()) continue
        if (!part.mayChange) {
            leave(NotCorrected.Forbidden(part.albumTitle), wanted.size)
            continue
        }
        // In their own album, the chosen person needs no connection.
        val target = if (to?.join?.albumId == part.albumId) to.copy(join = null) else to
        var answered = 0
        try {
            wanted.chunked(CORRECTION_LIMIT).forEach { chunk ->
                faces.correct(part.albumId, part.id, chunk, target).forEach {
                    if (it.isChanged) changed += it.photoId else leave(it.whyNot())
                }
                answered += chunk.size
            }
        } catch (e: GalleryException) {
            if (failure == null) failure = e
            leave(NotCorrected.Failed(e.problem), wanted.size - answered)
        }
    }
    if (changed.isEmpty() && failure != null) throw failure
    return CorrectionResult(changed, left, parts.find { part -> part.photoIds.any { it !in changed } })
}

private fun Correction.whyNot() = when (reason) {
    Correction.UNTAGGED -> NotCorrected.Untagged
    Correction.GONE -> NotCorrected.Gone
    else -> NotCorrected.Impossible
}

/**
 * Tells what was corrected.
 *
 * @param name who was in the photos.
 * @param to who is there now, or null when nobody took the place of [name].
 */
fun CorrectionResult.text(resources: Resources, name: String, to: String?): String {
    fun photos(count: Int) = resources.getQuantityString(R.plurals.photos, count, count)
    val done = when {
        changed.isEmpty() -> null
        to == null -> resources.getString(R.string.person_untagged, name, photos(changed.size))
        else -> resources.getString(R.string.person_corrected, to, name, photos(changed.size))
    }
    return (listOfNotNull(done) + left.map { (reason, count) ->
        resources.getString(R.string.person_not_changed, photos(count), reason.text(resources))
    }).joinToString(" ")
}

private fun NotCorrected.text(resources: Resources): String = when (this) {
    is NotCorrected.Forbidden -> resources.getString(R.string.person_not_changed_album, albumTitle)
    NotCorrected.Untagged -> resources.getString(R.string.person_not_changed_untagged)
    NotCorrected.Gone -> resources.getString(R.string.person_not_changed_gone)
    NotCorrected.Impossible -> resources.getString(R.string.person_not_changed_other)
    is NotCorrected.Failed -> problem.text(resources).removeSuffix(".")
}
