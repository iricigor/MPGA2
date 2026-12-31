package online.iric.galleb.recognition

import kotlinx.serialization.Serializable
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.PersonName

/**
 * What the service says about face recognition in an album.
 *
 * @property version the models and steps whose results the service accepts.
 * @property on whether an Admin turned recognition on for this album.
 */
@Serializable
data class RecognitionRules(val version: String, val on: Boolean = false) {
    /** Whether this app calculates face data exactly as everybody else in the album. */
    val isSupported: Boolean get() = version == FaceModels.VERSION
}

/** What a device calculated for one face. The [area] belongs to the photo without edits. */
class ScannedFace(val area: FaceArea, val data: FaceData)

/**
 * @property area the place in the photo as it is shown now, or null when editing cut the face off.
 * @property personId whom somebody named here, or null.
 * @property rejected people who this face is not, as somebody said.
 */
data class RecognizedFace(
    val id: String, val area: FaceArea?, val data: FaceData, val personId: String? = null, val rejected: List<String> = emptyList(),
)

/** @property editVersion tells to which version of the shown picture the areas belong. */
data class RecognizedPhoto(val photoId: String, val editVersion: Int, val faces: List<RecognizedFace>)

@Serializable
data class FaceKey(val photoId: String, val id: String)

/** @property photos every scanned photo, including those without faces. */
data class Recognized(val photos: List<RecognizedPhoto>, val people: List<PersonName>)

/** @property reason is one of the constants in [FaceRecognition]. */
data class SkippedFace(val key: FaceKey, val reason: String)

/**
 * What became of the chosen faces.
 *
 * @property person whom the name belongs to, when at least one face has it now.
 */
data class NamingResult(
    val done: List<FaceKey>, val skipped: List<SkippedFace>, val album: Album, val person: PersonName? = null,
)

/** @property cleanupPending whether the service still has to delete some of the face data. */
data class SwitchResult(val album: Album, val cleanupPending: Boolean = false)

/**
 * @property photoIds the photos that this user may scan and nobody has scanned yet.
 * @property canScan whether the user may scan any photo of the album, also one that is scanned already. Null when the
 * service does not tell it yet.
 */
data class PendingScans(val photoIds: List<String>, val canScan: Boolean? = null)

/** The code of the service's answer once an Admin turned recognition off. */
const val RECOGNITION_OFF = "recognition_off"

/** Face data of one album, for those who may tag people in it. Every failure is a GalleryException. */
interface FaceRecognition {
    /** Turning it off deletes all face data. The names that people gave stay. */
    suspend fun switch(albumId: String, on: Boolean): SwitchResult

    suspend fun read(albumId: String): Recognized

    suspend fun pending(albumId: String): PendingScans

    /** Stores a scan, unless another device was faster. */
    suspend fun save(albumId: String, photoId: String, faces: List<ScannedFace>)

    /** Gives the faces a name. Names that somebody gave before stay as they are. */
    suspend fun name(albumId: String, name: String, faces: List<FaceKey>): NamingResult

    /**
     * Remembers that the faces are not this person.
     *
     * @param personAlbumId when the person is in another album.
     */
    suspend fun reject(albumId: String, personId: String, faces: List<FaceKey>, personAlbumId: String? = null): NamingResult

    companion object {
        /** Somebody else gave the face another name meanwhile. */
        const val TAKEN = "taken"

        /** Contributors tag only the photos that they added. */
        const val FORBIDDEN = "forbidden"

        /** The photo has as many tags as it can have. */
        const val FULL = "full"

        /** The photo or the face is no longer there. */
        const val GONE = "gone"
    }
}
