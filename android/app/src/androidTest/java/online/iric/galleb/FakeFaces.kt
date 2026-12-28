package online.iric.galleb

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okio.Buffer

/** Answers like the gallery API about the people tagged in photos. Ana is on the first two photos, and Ivo on the second. */
class FakeFaces(private val canTag: Boolean = true) {
    private class Tag(val id: String, val photo: String, val person: String, val area: JsonElement)

    private val names = linkedMapOf("ana" to "Ana", "ivo" to "Ivo")
    private val box = Json.parseToJsonElement("""{"x":0.25,"y":0.25,"width":0.25,"height":0.25}""")
    private var tags = listOf(Tag("t1", "1", "ana", box), Tag("t2", "2", "ana", JsonNull), Tag("t3", "2", "ivo", box))

    /** What an album tells about people, after its other fields. */
    val album = ""","faces":{"nameLength":80}"""

    /** What decides whether the user can tag people in a photo, after its other fields. */
    val photo = ""","caption":"","tags":[],"descriptionVersion":0,"canDescribe":$canTag"""

    /** The person and the area of every tag of a photo. */
    @Synchronized
    fun on(photo: String): List<Pair<String, JsonObject?>> =
        tags.filter { it.photo == photo }.map { names.getValue(it.person) to it.area as? JsonObject }

    /** Is null for a request that is about something else. */
    @Synchronized
    fun answer(path: List<String>, request: Request, album: String?): FakeGallery.Answer? {
        val input = request.body?.takeIf { it.contentLength() != 0L }
            ?.let { body -> Json.parseToJsonElement(Buffer().also(body::writeTo).readUtf8()) as? JsonObject }
        fun text(name: String) = input?.get(name)?.jsonPrimitive?.content
        val id = path.getOrNull(3)
        return when (path.getOrNull(2)) {
            "faces" -> when {
                id == null -> ok("""{"items":[${names.keys.sortedByDescending(::photosOf).joinToString { person(it) }}]}""")
                id !in names -> FakeGallery.Answer(404, """{"error":"This person is no longer in the album."}""")
                request.method == "GET" -> ok(person(id, withPhotos = true))
                request.method == "PATCH" -> {
                    names[id] = text("name")!!
                    ok("""{"person":${person(id)},"album":$album}""")
                }

                request.method == "POST" -> {
                    val into = text("into")!!
                    tags = tags.map { if (it.person == id) Tag(it.id, it.photo, into, it.area) else it }
                    names -= id
                    ok("""{"person":${person(into)},"album":$album}""")
                }

                else -> {
                    tags = tags.filter { it.person != id }
                    names -= id
                    ok("""{"cleanupPending":false,"album":$album}""")
                }
            }

            "face-tags" -> {
                val tag = tags.find { it.id == path.getOrNull(4) }
                val area = input?.get("area")
                when (request.method) {
                    "POST" -> tags = tags + Tag(text("requestId")!!, id!!, named(text("name")!!), area ?: JsonNull)
                    "PATCH" -> tags = tags.map {
                        if (it !== tag) it else Tag(it.id, it.photo, text("name")?.let(::named) ?: it.person, area ?: it.area)
                    }
                    "DELETE" -> tags = tags - tag!!
                }
                val items = tags.filter { it.photo == id }.joinToString {
                    """{"id":"${it.id}","person":{"id":"${it.person}","name":${JsonPrimitive(names[it.person])}},"area":${it.area}}"""
                }
                ok("""{"items":[$items]${if (request.method == "GET") "" else ""","album":$album"""}}""")
            }

            else -> null
        }
    }

    private fun ok(body: String) = FakeGallery.Answer(200, body)

    private fun named(name: String) = names.entries.find { it.value == name }?.key ?: name.lowercase().also { names[it] = name }

    private fun photosOf(person: String) = tags.filter { it.person == person }.map { it.photo }.distinct().size

    private fun person(id: String, withPhotos: Boolean = false): String {
        val own = tags.filter { it.person == id }
        val face = own.maxByOrNull { if (it.area is JsonObject) 1 else 0 }
        val photos = own.map { "\"${it.photo}\"" }.distinct()
        return """{"id":"$id","name":${JsonPrimitive(names[id])},"photoCount":${photos.size},
            "face":${face?.let { """{"photoId":"${it.photo}","area":${it.area}}""" }}
            ${if (withPhotos) ""","photoIds":$photos""" else ""}}"""
    }
}
