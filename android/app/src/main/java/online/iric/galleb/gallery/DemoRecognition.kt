package online.iric.galleb.gallery

import online.iric.galleb.recognition.FaceData
import online.iric.galleb.recognition.FaceKey
import online.iric.galleb.recognition.FaceRecognition
import online.iric.galleb.recognition.NamingResult
import online.iric.galleb.recognition.PendingScans
import online.iric.galleb.recognition.RECOGNITION_OFF
import online.iric.galleb.recognition.Recognized
import online.iric.galleb.recognition.RecognizedFace
import online.iric.galleb.recognition.RecognizedPhoto
import online.iric.galleb.recognition.ScannedFace
import online.iric.galleb.recognition.SkippedFace
import online.iric.galleb.recognition.SwitchResult
import online.iric.galleb.recognition.matchTags

/**
 * The face data of the demo, in memory only, by the rules of the gallery service: a name exists only as a tag, and
 * suggestions are never stored.
 *
 * @param photos what the album shows.
 * @param setOn remembers whether recognition is turned on for the album.
 */
class DemoRecognition(
    private val album: (albumId: String) -> Album,
    private val photos: (albumId: String) -> List<Photo>,
    private val setOn: (albumId: String, on: Boolean) -> Album,
    private val names: DemoFaces,
    private val newId: () -> String,
) : FaceRecognition, DemoFaces.Follower {
    /** @property area is relative to the photo without edits. */
    private data class StoredFace(val id: String, val area: FaceArea, val data: FaceData, val rejected: List<String> = emptyList()) {
        fun rejecting(personId: String) = copy(rejected = (rejected + personId).distinct())
    }

    private class Scan(val albumId: String, val faces: List<StoredFace>)

    private val scans = mutableMapOf<String, Scan>()

    init {
        names.follower = this
    }

    override suspend fun switch(albumId: String, on: Boolean): SwitchResult {
        if (!on) scans.values.removeAll { it.albumId == albumId }
        return SwitchResult(setOn(albumId, on))
    }

    override suspend fun read(albumId: String): Recognized {
        requireOn(albumId)
        return Recognized(photos(albumId).filter { it.id in scans }.map(::describe), names.namesIn(albumId))
    }

    override suspend fun pending(albumId: String): PendingScans {
        requireOn(albumId)
        val allowed = photos(albumId).filter { it.description?.canEdit == true }.map(Photo::id)
        return PendingScans(allowed.filter { it !in scans }, canScan = allowed.isNotEmpty())
    }

    override suspend fun save(albumId: String, photoId: String, faces: List<ScannedFace>) {
        requireOn(albumId)
        if (photos(albumId).none { it.id == photoId }) throw GalleryException(Problem.Failed(404, "This photo no longer exists."))
        if (photoId !in scans) scans[photoId] = Scan(albumId, faces.map { StoredFace(newId(), it.area.rounded(), it.data) })
    }

    override suspend fun name(albumId: String, name: String, faces: List<FaceKey>): NamingResult {
        val result = decide(albumId, faces) { photoId, face ->
            val owner = ownersIn(photoId)[face.id]?.person
            if (owner == null) names.addRecognized(albumId, photoId, name, face.area)
            FaceRecognition.TAKEN.takeIf { owner != null && !isSamePerson(owner.name, name) }
        }
        return if (result.done.isEmpty()) result
        else result.copy(person = names.namesIn(albumId).find { isSamePerson(it.name, name) })
    }

    override suspend fun reject(albumId: String, personId: String, faces: List<FaceKey>, personAlbumId: String?): NamingResult =
        decide(albumId, faces) { photoId, face ->
            change(photoId, face.id) { it.rejecting(personId) }
            null
        }

    override fun corrected(photoId: String, tagId: String) {
        val (faceId, tag) = ownerBy(photoId, tagId) ?: return
        change(photoId, faceId) { it.rejecting(tag.person.id) }
    }

    override fun removed(photoId: String, tagId: String) {
        val (faceId) = ownerBy(photoId, tagId) ?: return
        change(photoId, faceId) { null }
    }

    override fun merged(personId: String, into: String) {
        scans.replaceAll { _, scan ->
            Scan(scan.albumId, scan.faces.map { if (personId in it.rejected) it.rejecting(into) else it })
        }
    }

    /** For photos that are deleted permanently or move to another album. */
    fun forget(photoIds: Collection<String>) {
        scans -= photoIds.toSet()
    }

    private fun requireOn(albumId: String) {
        if (album(albumId).details?.recognition?.on != true) {
            throw GalleryException(Problem.Failed(409, "Face recognition is turned off for this album.", RECOGNITION_OFF))
        }
    }

    private fun facesIn(photoId: String) = scans[photoId]?.faces.orEmpty()

    /** The tags that name the faces of a photo, by the ID of the face. */
    private fun ownersIn(photoId: String) = matchTags(facesIn(photoId).associate { it.id to it.area }, names.storedTags(photoId))

    private fun ownerBy(photoId: String, tagId: String) = ownersIn(photoId).entries.find { it.value.id == tagId }

    private fun describe(photo: Photo): RecognizedPhoto {
        val owners = ownersIn(photo.id)
        return RecognizedPhoto(photo.id, photo.editVersion ?: 0, facesIn(photo.id).map {
            RecognizedFace(it.id, photo.shown(it.area), it.data, owners[it.id]?.person?.id, it.rejected)
        })
    }

    /** @param change returns null to delete the face. */
    private fun change(photoId: String, faceId: String, change: (StoredFace) -> StoredFace?) {
        val scan = scans[photoId] ?: return
        scans[photoId] = Scan(scan.albumId, scan.faces.mapNotNull { if (it.id == faceId) change(it) else it })
    }

    /** @param act returns why the face is skipped, or null. */
    private fun decide(albumId: String, chosen: List<FaceKey>, act: (photoId: String, StoredFace) -> String?): NamingResult {
        requireOn(albumId)
        val here = photos(albumId).map(Photo::id).toSet()
        val done = mutableListOf<FaceKey>()
        val skipped = mutableListOf<SkippedFace>()
        for (key in chosen) {
            val face = facesIn(key.photoId).find { it.id == key.id && key.photoId in here }
            val reason = if (face == null) FaceRecognition.GONE else act(key.photoId, face)
            if (reason == null) done += key else skipped += SkippedFace(key, reason)
        }
        return NamingResult(done, skipped, album(albumId))
    }
}
