package online.iric.galleb.recognition

import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.AlbumInput
import online.iric.galleb.gallery.DemoGallery
import online.iric.galleb.gallery.EditedPicture
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.NO_EDIT
import online.iric.galleb.gallery.PhotoDetails
import online.iric.galleb.gallery.UploadFile

/** Two places in a photo without edits. */
internal val LEFT = FaceArea(0.1, 0.2, 0.2, 0.3)
internal val RIGHT = FaceArea(0.6, 0.2, 0.2, 0.3)

/** An edit of a photo with 1600 x 1200 pixels that cuts off [RIGHT] and shows [LEFT] in another place. */
internal val QUARTER = NO_EDIT.copy(turns = 1, crop = FaceArea(0.5, 0.0, 0.5, 0.5))
internal val LEFT_IN_QUARTER = FaceArea(0.0, 0.2, 0.6, 0.4)

/** Face data that is only similar to other data with the same seed. */
internal fun testData(seed: Int) = FaceData(
    ByteArray(FaceData.SIZE).also {
        it[seed] = 127
        it[127] = 20
    },
)

/** What a scan finds in a picture of a [TestAlbum]. */
internal fun facesOf(picture: ByteArray) = picture.zip(listOf(LEFT, RIGHT)) { seed, area -> ScannedFace(area, testData(seed.toInt())) }

/** A demo with an album whose photos consist of the seeds of their faces: the first one [LEFT], the second one [RIGHT]. */
internal class TestAlbum(private vararg val pictures: List<Int>, isOn: Boolean = true) {
    val demo = DemoGallery(
        "Demo Admin", "demo.admin@example.com", capacity = 100, render = { _, _, _ -> EditedPicture(byteArrayOf(99), 600, 800) },
    ) { file -> PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 1600, 1200, emptyList()) }
    val recognition get() = demo.recognition
    val id = runBlocking { add("First") }
    val photos = runBlocking {
        pictures.mapIndexed { index, seeds -> demo.addPhoto(id, "batch", index, UploadFile("$index.jpg", seeds.toPicture())) {}.id }
    }

    init {
        if (isOn) runBlocking { recognition.switch(id, true) }
    }

    private fun List<Int>.toPicture() = ByteArray(size) { get(it).toByte() }

    suspend fun add(title: String) = demo.createAlbum(AlbumInput(title, "", "", "")).id

    suspend fun scan() = photos.zip(pictures) { photo, seeds ->
        recognition.save(id, photo, facesOf(seeds.toPicture()))
    }

    suspend fun face(photo: Int, index: Int = 0): FaceKey {
        val faces = recognition.read(id).photos.first { it.photoId == photos[photo] }.faces
        return FaceKey(photos[photo], faces[index].id)
    }

    /** The names of the faces of each scanned photo, with the names that somebody rejected in brackets. */
    suspend fun names(): List<List<String>> {
        val (photos, people) = recognition.read(id)
        fun name(id: String?) = people.find { it.id == id }?.name ?: "-"
        return photos.map { photo ->
            photo.faces.map { face -> name(face.personId) + face.rejected.joinToString("") { " (${name(it)})" } }
        }
    }
}
