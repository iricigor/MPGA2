package online.iric.galleb

import okhttp3.HttpUrl
import okhttp3.Request
import okio.Buffer
import online.iric.galleb.FakeGallery.Answer

/** Finds photos of the album "split" by what they show, in the [order] of the guesses. */
class FakeGuesses(private val order: List<Int>, private var isOn: Boolean = true) {
    val album = rules(isOn)

    @Volatile
    var waiting = 0

    /** What a search answers instead of the photos. */
    @Volatile
    var refusal: Answer? = null

    /** How many of the guesses match strongly and how many possibly; the others are weak. Older services do not tell. */
    @Volatile
    var matches: Pair<Int, Int>? = null

    private fun matchOf(index: Int): String = matches!!.let { (strong, possible) ->
        if (index < strong) "strong" else if (index < strong + possible) "possible" else "weak"
    }

    /** Every text finds the same photos. */
    fun find(url: HttpUrl, photo: (Int) -> String): Answer {
        refusal?.let { return it }
        val start = url.queryParameter("cursor")?.toInt() ?: 0
        val end = start + STEP
        val items = order.withIndex().drop(start).take(STEP).joinToString { (index, number) ->
            val match = if (matches == null) "" else ""","match":"${matchOf(index)}""""
            """{${photo(number)},"albumId":"split","albumTitle":"Summer in Split"$match}"""
        }
        val next = if (matches != null && end < order.size) ""","nextMatch":"${matchOf(end)}"""" else ""
        return Answer(200, """{"items":[$items],"waiting":$waiting,"cursor":${if (end < order.size) "\"$end\"" else null}$next}""")
    }

    /** @param change changes what the gallery knows of the album, and tells the result. */
    fun setting(request: Request, change: ((String) -> String) -> String): Answer {
        if (request.method == "GET") return Answer(200, """{"total":30,"done":${30 - waiting},"failed":0}""")
        val before = rules(isOn)
        isOn = Buffer().also(request.body!!::writeTo).readUtf8() == """{"enabled":true}"""
        return Answer(200, """{"cleanupPending":false,"album":${change { it.replace(before, rules(isOn)) }}}""")
    }

    private fun rules(isOn: Boolean) = ""","photoSearch":{"on":$isOn}"""

    private companion object {
        const val STEP = 12
    }
}
