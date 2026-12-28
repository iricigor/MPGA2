package online.iric.galleb.gallery

import java.text.Normalizer
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/** Characters that some system does not allow in file names, or that make a name look different from what it is. */
private val UNSAFE = Regex("""[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]""")
private val EXTENSION = Regex("""\.[^.\s]{1,10}$""")

/** Names that Windows keeps for devices, with any extension. */
private val DEVICE = Regex("""(con|prn|aux|nul|com\d|lpt\d)""", RegexOption.IGNORE_CASE)
private const val MAX_NAME_BYTES = 200

/** Makes a name that every system can store, and that cannot lead out of its folder. */
fun safeName(name: String, fallback: String = "photo"): String {
    val clean = UNSAFE.replace(Normalizer.normalize(name, Normalizer.Form.NFC), "_").trim { it.isWhitespace() || it == '.' }
    val extension = EXTENSION.find(clean)?.value.orEmpty()
    val stem = clean.dropLast(extension.length).cutTo(MAX_NAME_BYTES - extension.toByteArray().size).trimEnd()
        .ifEmpty { fallback }
    return (if (DEVICE.matches(stem.substringBefore('.'))) "_$stem" else stem) + extension
}

/** Keeps as many whole characters as fit into this many bytes of UTF-8. */
private fun String.cutTo(bytes: Int): String {
    var used = 0
    var end = 0
    while (end < length) {
        val character = codePointAt(end)
        used += String(Character.toChars(character)).toByteArray().size
        if (used > bytes) break
        end += Character.charCount(character)
    }
    return substring(0, end)
}

/** Numbers names that occur more than once, without taking the name of another file. Letter case makes no difference. */
fun distinctNames(names: List<String>): List<String> {
    val safe = names.map { safeName(it) }
    val taken = safe.mapTo(mutableSetOf()) { it.lowercase() }
    val used = mutableSetOf<String>()
    val counters = mutableMapOf<String, Int>()
    return safe.map { name ->
        val key = name.lowercase()
        if (used.add(key)) return@map name
        val extension = EXTENSION.find(name)?.value.orEmpty()
        var number = counters[key] ?: 1
        var other: String
        do {
            number++
            other = "${name.dropLast(extension.length)} ($number)$extension"
        } while (!taken.add(other.lowercase()))
        counters[key] = number
        other
    }
}

private val CAPTURED = Regex("""(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?.*""")

/** When a photo was taken according to its file, or else the closest that is known. */
fun fileTime(photo: Photo): Instant {
    fun instant(text: String) = try {
        Instant.parse(text)
    } catch (_: DateTimeException) {
        null
    }
    val captured = CAPTURED.matchEntire(photo.captured)?.groupValues?.drop(1)?.map { it.ifEmpty { "0" }.toInt() }?.let {
        try {
            LocalDateTime.of(it[0], it[1], it[2], it[3], it[4]).atZone(ZoneId.systemDefault()).toInstant()
        } catch (_: DateTimeException) {
            null
        }
    }
    return captured ?: instant(photo.fileDate) ?: instant(photo.uploadedAt) ?: Instant.now()
}
