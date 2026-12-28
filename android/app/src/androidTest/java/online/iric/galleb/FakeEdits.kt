package online.iric.galleb

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okio.Buffer

/** Answers like the gallery API about edited photos. */
class FakeEdits {
    private class Edited(val version: Int, val steps: JsonElement)

    private val photos = ConcurrentHashMap<String, Edited>()

    /** Whether the service fails to create the next picture. */
    @Volatile
    var failsOnce = false

    /** Holds an answer back until this is open. */
    @Volatile
    var gate = CountDownLatch(0)

    /** What an album tells about editing, after its other fields. */
    val album = ""","editPhotos":true,"coverVersion":0"""

    /** What a photo tells about its edit and who may change it, after its other fields. */
    fun photo(id: String): String {
        val edited = photos[id]
        return ""","caption":"","tags":[],"descriptionVersion":0,"canDescribe":true,
            "edit":${edited?.steps ?: JsonNull},"editVersion":${edited?.version ?: 0}"""
    }

    fun versionOf(id: String) = photos[id]?.version ?: 0

    /** How many quarter turns to the right a photo has. */
    fun turnsOf(id: String): Int? = (photos[id]?.steps as? JsonObject)?.get("turns")?.jsonPrimitive?.int

    /** Turns a photo upside down, as another member would do meanwhile. */
    fun editAsSomeoneElse(id: String) = store(
        id, Json.parseToJsonElement(
            """{"turns":2,"angle":0,"crop":{"x":0,"y":0,"width":1,"height":1},"brightness":0,"contrast":0,"saturation":0}""",
        ),
    )

    private fun store(id: String, steps: JsonElement) {
        photos[id] = Edited(versionOf(id) + 1, steps)
    }

    /**
     * Is null for a request that is about something else.
     *
     * @param photo gives all fields of a photo.
     */
    fun answer(path: List<String>, request: Request, album: String?, photo: (String) -> String): FakeGallery.Answer? {
        if (request.method != "PUT" || path.getOrNull(4) != "edit") return null
        val id = path[3]
        val input = Json.parseToJsonElement(Buffer().also { request.body!!.writeTo(it) }.readUtf8()).jsonObject
        if (input.getValue("version").jsonPrimitive.int != versionOf(id)) {
            return FakeGallery.Answer(412, """{"error":"Someone else changed this photo.","code":"photo_edited"}""")
        }
        if (failsOnce) {
            failsOnce = false
            return FakeGallery.Answer(503, """{"error":"The edited picture could not be created."}""")
        }
        store(id, input["edit"] ?: JsonNull)
        gate.await(30, TimeUnit.SECONDS)
        return FakeGallery.Answer(200, """{"photo":{${photo(id)}},"album":$album}""")
    }
}
