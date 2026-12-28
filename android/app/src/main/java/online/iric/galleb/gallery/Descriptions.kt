package online.iric.galleb.gallery

import java.text.Collator
import java.text.Normalizer

/** The limits of the gallery service. */
const val CAPTION_LIMIT = 500
const val TAG_LIMIT = 20
const val TAG_LENGTH = 50

/**
 * What the album members read about a photo.
 *
 * @property version changes with every edit, so that nobody overwrites a text that they have not seen.
 * @property canEdit whether the user may change it.
 */
data class Description(
    val caption: String = "",
    val tags: List<String> = emptyList(),
    val version: Int = 0,
    val canEdit: Boolean = false,
) {
    val isEmpty: Boolean get() = caption.isEmpty() && tags.isEmpty()
}

private val SPACES = Regex("""[\s\p{Z}]+""")

fun tidyTag(tag: String): String = SPACES.replace(tag, " ").trim()

/** Tags are the same when they differ only in letter case or spacing. */
private fun tagKey(tag: String): String = Normalizer.normalize(tidyTag(tag), Normalizer.Form.NFC).lowercase()

/** Keeps the first spelling of each tag. */
fun uniqueTags(tags: List<String>): List<String> = tags.distinctBy(::tagKey)

/** @return null when the photo would have too many tags. */
fun changeTags(tags: List<String>, add: List<String>, remove: List<String>): List<String>? {
    val removed = remove.map(::tagKey).toSet()
    return uniqueTags(tags.filter { tagKey(it) !in removed } + add).takeIf { it.size <= TAG_LIMIT }
}

/** How many of these photos have each tag. The tags are in the order of [tagsOf]. */
fun countTags(photos: List<Photo>): List<Pair<String, Int>> {
    val used = photos.map { photo -> photo.description?.tags.orEmpty().map(::tagKey).toSet() }
    return tagsOf(photos).map { tag -> tag to used.count { tagKey(tag) in it } }
}

/** The tags used on these photos, most used first. */
fun tagsOf(photos: List<Photo>): List<String> =
    photos.flatMap { it.description?.tags.orEmpty() }.groupBy(::tagKey).values
        .sortedWith(compareByDescending<List<String>> { it.size }.thenBy(Collator.getInstance()) { it.first() })
        .map { it.first() }

/** Adds typed text, in which commas separate tags. A tag the album already has keeps the spelling it has there. */
fun addTags(chosen: List<String>, typed: String, known: List<String>): List<String> {
    val spelling = known.associateBy(::tagKey)
    val added = typed.split(",").map(::tidyTag).filter { it.isNotEmpty() }
    return uniqueTags(chosen + added.map { spelling[tagKey(it)] ?: it })
}

/** Tags of the album that fit what is being typed and are not chosen yet, best first. */
fun suggestTags(known: List<String>, chosen: List<String>, typed: String, total: Int = 6): List<String> {
    val text = tagKey(typed)
    val used = chosen.map(::tagKey).toSet()
    fun rank(tag: String): Int? {
        val key = tagKey(tag)
        val at = key.indexOf(text)
        return when {
            at < 0 -> null
            at == 0 -> 0
            key[at - 1] == ' ' -> 1
            else -> 2
        }
    }
    return known.filter { tagKey(it) !in used }.mapNotNull { tag -> rank(tag)?.let { tag to it } }
        .sortedBy { it.second }.take(total).map { it.first }
}
