package online.iric.galleb

import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.recognition.FaceData
import online.iric.galleb.recognition.FaceReader
import online.iric.galleb.recognition.FaceReading
import online.iric.galleb.recognition.ScannedFace

/** Finds these faces in one photo after the other, whatever the photos show. Needs no download and no network. */
class FakeFaceReading(private vararg val photos: List<ScannedFace>) : FaceReading {
    override suspend fun isPossible() = true

    override suspend fun missingBytes() = 38_926_091L

    override suspend fun open(onProgress: (Long) -> Unit) = object : FaceReader {
        private var next = 0

        override suspend fun read(picture: ByteArray) = photos.getOrElse(next++) { emptyList() }

        override fun close() = Unit
    }
}

/** The face of the person with this number. Those of different people have nothing in common. */
fun faceOf(person: Int, area: FaceArea) =
    ScannedFace(area, FaceData(ByteArray(FaceData.SIZE) { if (it % 8 == person) 127 else 0 }))
