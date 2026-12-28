package online.iric.galleb.gallery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FileNamesTest {
    @Test
    fun `keeps names inside the folder and usable on every system`() {
        val names = mapOf(
            "Šljivovica ћирилица 山.jpg" to "Šljivovica ћирилица 山.jpg",
            "S\u030Cljiva.jpg" to "Šljiva.jpg",
            "../../etc/passwd" to "_.._etc_passwd",
            "C:\\Users\\me\\a.jpg" to "C__Users_me_a.jpg",
            "a<b>:\"|?*\u0000.jpg" to "a_b_______.jpg",
            "photo\u202Egpj.exe" to "photo_gpj.exe",
            " spaced . " to "spaced",
            "con.jpg" to "_con.jpg",
            ".." to "photo",
            "" to "photo",
        )
        names.forEach { (name, expected) -> assertEquals(expected, safeName(name)) }
        assertEquals("album", safeName(" ", fallback = "album"))

        val long = safeName("ш".repeat(300) + ".jpeg")
        assertTrue(long.toByteArray().size <= 200 && long.endsWith("ш.jpeg"))
        assertEquals("🎉".repeat(49) + ".jpg", safeName("🎉".repeat(80) + ".jpg"))
    }

    @Test
    fun `numbers equal names without taking the name of another file`() {
        assertEquals(
            listOf("a.jpg", "A (3).jpg", "a (2).jpg", "a (4).jpg", "b", "b (2)", "c_d", "c_d (2)"),
            distinctNames(listOf("a.jpg", "A.jpg", "a (2).jpg", "a.jpg", "b", "b", "c/d", "c:d")),
        )
    }
}
