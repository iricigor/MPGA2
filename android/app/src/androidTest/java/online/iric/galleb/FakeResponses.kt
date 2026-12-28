package online.iric.galleb

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request
import okio.Buffer

/** Answers like the gallery API about reactions and comments. Ana has already responded to the first photo. */
class FakeResponses {
    private class Comment(val id: String, val text: String, val isOwn: Boolean, val requestId: String?, val isEdited: Boolean = false)

    private var written = 1
    private val anas = mapOf("1" to "❤️")
    private val own = mutableMapOf<String, String>()
    private val comments = mutableMapOf("1" to listOf(Comment("001", "What a view!", isOwn = false, requestId = null)))

    /** What an album tells about responses, after its other fields. */
    val album = ""","responses":{"reactions":["❤️","😂","😮","👏","🎉","😢"],"commentLength":1000}"""

    /** What a photo tells about responses, after its other fields. */
    @Synchronized
    fun counts(photo: String) =
        ""","reactionCount":${listOfNotNull(anas[photo], own[photo]).size},"commentCount":${comments[photo].orEmpty().size}"""

    /** Is null for a request that is about something else. */
    @Synchronized
    fun answer(path: List<String>, request: Request): FakeGallery.Answer? {
        val photo = path.getOrNull(3) ?: return null
        val input = request.body?.let { body -> Json.parseToJsonElement(Buffer().also(body::writeTo).readUtf8()).jsonObject }
        fun input(name: String) = input!!.getValue(name).jsonPrimitive.content
        return when (path[2]) {
            "reactions" -> {
                if (request.method == "PUT") own[photo] = input("reaction")
                if (request.method == "DELETE") own -= photo
                val items = listOfNotNull(anas[photo]?.let { it to ANA }, own[photo]?.let { it to ADA })
                    .map { (reaction, person) -> """{"reaction":"$reaction","person":$person}""" }
                FakeGallery.Answer(200, """{"mine":${own[photo]?.let { "\"$it\"" }},"items":$items}""")
            }

            "comments" -> comment(photo, path.getOrNull(4), request.method, ::input)
            else -> null
        }
    }

    private fun comment(photo: String, id: String?, method: String, input: (String) -> String): FakeGallery.Answer {
        val known = comments[photo].orEmpty()
        val old = known.find { it.id == id }
        return when (method) {
            "GET" -> FakeGallery.Answer(200, """{"items":${known.map(::json)},"cursor":null}""")
            "POST" -> {
                val comment = known.find { it.requestId == input("requestId") }
                    ?: Comment((++written).toString().padStart(3, '0'), input("text"), isOwn = true, input("requestId"))
                        .also { comments[photo] = known + it }
                FakeGallery.Answer(201, json(comment))
            }

            "PATCH" -> {
                val edited = Comment(old!!.id, input("text"), old.isOwn, old.requestId, isEdited = true)
                comments[photo] = known.map { if (it === old) edited else it }
                FakeGallery.Answer(200, json(edited))
            }

            else -> {
                comments[photo] = known - old!!
                FakeGallery.Answer(204, "")
            }
        }
    }

    private fun json(comment: Comment) =
        """{"id":"${comment.id}","text":${JsonPrimitive(comment.text)},"createdAt":"2026-06-21T10:00:00.000Z",
            "editedAt":"${if (comment.isEdited) "2026-06-22T10:00:00.000Z" else ""}","author":${if (comment.isOwn) ADA else ANA},
            "canEdit":${comment.isOwn},"canDelete":${comment.isOwn}}"""

    private companion object {
        const val ADA = """{"id":"u1","name":"Ada","imageUrl":"","isSelf":true}"""
        const val ANA = """{"id":"u2","name":"Ana Kova","imageUrl":"","isSelf":false}"""
    }
}