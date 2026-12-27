package online.iric.galleb.gallery

import java.security.MessageDigest
import okio.ByteString.Companion.toByteString

/** A photo of an album, or of its recycle bin, whose file has this SHA-256 [digest]. */
data class KnownPhoto(val digest: String, val id: String, val name: String, val inBin: Boolean = false)

/** What a chosen file is identical to. */
sealed interface Match {
    data class Existing(val photo: KnownPhoto) : Match

    /** @property name that of a file which was chosen as well. */
    data class Chosen(val name: String) : Match
}

/** @property digest empty when the file cannot be compared. */
data class ChosenFile(val name: String, val digest: String)

/** The digest that the gallery stores with each photo. */
fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).toByteString().hex()

/** Returns one entry per file, which is null for a file to upload without asking. */
fun matchFiles(files: List<ChosenFile>, known: List<KnownPhoto>): List<Match?> {
    val photos = known.associateBy(KnownPhoto::digest)
    val seen = mutableMapOf<String, String>()
    return files.map { (name, digest) ->
        when {
            digest.isEmpty() -> null
            digest in photos -> Match.Existing(photos.getValue(digest))
            digest in seen -> Match.Chosen(seen.getValue(digest))
            else -> {
                seen[digest] = name
                null
            }
        }
    }
}

/** The photos of one album that have identical files, in the order of the album. */
fun duplicateGroups(photos: List<Photo>): List<List<Photo>> =
    photos.filter { it.digest.isNotEmpty() }.groupBy(Photo::digest).values.filter { it.size > 1 }

/** The copy most likely wanted: a chosen one, the cover, one with a corrected date, somebody else's, or the first. */
fun copyToKeep(group: List<Photo>, kept: Set<String>, coverId: String?): Photo =
    group.find { it.id in kept }
        ?: group.find { it.id == coverId }
        ?: group.find { it.date.isNotEmpty() }
        ?: group.find { !it.canDelete }
        ?: group.first()

/** The copies that the user may delete, so that one copy stays. */
fun extraCopies(group: List<Photo>, kept: Set<String>, coverId: String?): List<Photo> {
    val keep = copyToKeep(group, kept, coverId)
    return group.filter { it != keep && it.canDelete }
}
