package online.iric.galleb.recognition

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.coroutines.runBlocking
import online.iric.galleb.gallery.Everybody
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.gallery.PersonName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The website passes the same tests with the same files, in tests/recognition.test.ts. */
class ConsistencyTest {
    private val expected = sharedJson("expected.json")

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun JsonObject.items(name: String) = getValue(name).jsonArray.map { it.jsonObject }
    private fun JsonObject.area() = get("area")?.takeIf { it != JsonNull }?.jsonObject?.run {
        val (x, y, width, height) = listOf("x", "y", "width", "height").map { getValue(it).jsonPrimitive.double }
        FaceArea(x, y, width, height)
    }

    private fun JsonObject.texts() = mapValues { it.value.jsonPrimitive.content }

    @Test
    fun `finds the same faces and nearly the same data as the website`() {
        assertEquals(FaceModels.VERSION, expected.text("version"))
        testModels().use { model ->
            for (picture in expected.items("pictures")) {
                val name = picture.text("file")
                val faces = model.read(readPicture(sharedFile(name)))
                val known = picture.items("faces")
                assertEquals(name, known.size, faces.size)
                for ((face, other) in faces.zip(known)) {
                    val area = requireNotNull(other.area())
                    assertEquals(area.x, face.area.x, 0.001)
                    assertEquals(area.y, face.area.y, 0.001)
                    assertEquals(area.width, face.area.width, 0.001)
                    assertEquals(area.height, face.area.height, 0.001)
                    val similarity = face.data.similarity(FaceData.decode(other.text("data")))
                    println("$name: similarity to the website's face data $similarity")
                    assertTrue("$name $similarity", similarity > 0.999)
                }
            }
        }
    }

    @Test
    fun `names, suggests and groups the faces of an album like the website`() = runBlocking {
        val photos = sharedJson("matching.json").items("photos").map { photo ->
            val faces = photo.items("faces")
            val tags = photo.items("tags").map { FaceTag(it.text("id"), PersonName(it.text("personId"), ""), it.area()) }
            val names = matchTags(faces.associate { it.text("id") to it.area() }, tags)
            RecognizedPhoto(photo.text("photoId"), 0, faces.map { face ->
                val rejected = face.getValue("rejected").jsonArray.map { it.jsonPrimitive.content }
                RecognizedFace(face.text("id"), face.area(), FaceData.decode(face.text("data")), names[face.text("id")]?.person?.id, rejected)
            })
        }
        val matching = expected.getValue("matching").jsonObject
        val named = photos.flatMap { it.faces }.mapNotNull { face -> face.personId?.let { face.id to it } }.toMap()
        assertEquals(matching.getValue("names").jsonObject.texts(), named)
        val suggested = suggestPeople(photos)
        assertEquals(matching.getValue("suggestions").jsonObject.texts(), suggested)
        val others = photos.flatMap { photo -> photo.faces.map { FoundFace(photo.photoId, it) } }
            .filter { it.face.personId == null && it.face.id !in suggested }
        assertEquals(
            matching.getValue("groups").jsonArray.map { group -> group.jsonArray.map { it.jsonPrimitive.content } },
            groupFaces(others).map { group -> group.map { it.face.id } },
        )
    }

    @Test
    fun `compares the people of several albums like the website`() {
        val example = sharedJson("matching.json")
        val data = example.items("photos").flatMap { it.items("faces") }.associateBy { it.text("id") }
        val across = example.getValue("across").jsonObject
        fun JsonObject.ids(name: String) = getValue(name).jsonArray.map { it.jsonPrimitive.content }
        val everybody = Json.decodeFromString<Everybody>(
            JsonObject(mapOf("items" to across.getValue("humans"), "different" to across.getValue("different"))).toString(),
        )
        val result = compareAlbums(
            albumId = across.text("albumId"),
            names = across.ids("names"),
            everybody = everybody,
            photos = across.getValue("photos").jsonObject.mapValues { (_, photos) ->
                photos.jsonArray.map { it.jsonObject }.map { photo ->
                    RecognizedPhoto(photo.text("photoId"), 0, photo.items("faces").map { face ->
                        val known = data.getValue(face.text("id"))
                        val person = face["personId"]?.takeIf { it != JsonNull }?.jsonPrimitive?.content
                        RecognizedFace(face.text("id"), known.area(), FaceData.decode(known.text("data")), person, face.ids("rejected"))
                    })
                }
            },
            suggested = across.ids("suggested").toSet(),
            later = across.getValue("later").jsonArray.map { pair -> pair.jsonArray.map { it.jsonPrimitive.content }.toSet() }.toSet(),
        )
        val answer = expected.getValue("across").jsonObject
        assertEquals(
            answer.items("questions").map { Triple(it.text("own").toInt(), it.text("other").toInt(), it.text("byName").toBoolean()) },
            result.questions.map { Triple(everybody.humans.indexOf(it.own), everybody.humans.indexOf(it.other), it.byName) },
        )
        assertEquals(
            answer.getValue("suggestions").jsonObject.texts(),
            result.suggestions.mapValues { everybody.humans.indexOf(it.value).toString() },
        )
    }

    /** The compiler knows only the classes of Android, but these tests run on a computer. */
    private fun readPicture(file: File): Pixels {
        val image = Class.forName("javax.imageio.ImageIO").getMethod("read", File::class.java).invoke(null, file)
        val type = image.javaClass
        val int = Int::class.javaPrimitiveType
        val width = type.getMethod("getWidth").invoke(image) as Int
        val height = type.getMethod("getHeight").invoke(image) as Int
        val colors = type.getMethod("getRGB", int, int, int, int, IntArray::class.java, int, int)
            .invoke(image, 0, 0, width, height, null, 0, width) as IntArray
        return Pixels(width, height, colors)
    }
}
