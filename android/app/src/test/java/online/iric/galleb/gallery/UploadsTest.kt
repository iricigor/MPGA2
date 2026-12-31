package online.iric.galleb.gallery

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class UploadsTest {
    private val jpeg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0)

    private fun heic(major: String, compatible: String): ByteArray =
        ByteBuffer.allocate(20).putInt(20).put("ftyp".toByteArray()).put(major.toByteArray()).putInt(0)
            .put(compatible.toByteArray()).array()

    @Test
    fun `still formats accepted and unsupported or corrupt containers rejected`() {
        val accepted = listOf(
            UploadFile("jpeg", jpeg),
            UploadFile("png", byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10)),
            UploadFile("webp", "RIFF0000WEBP".toByteArray()),
            UploadFile("still.heic", heic("mif1", "heic")),
        )
        for (file in accepted) file.validate()
        assertEquals(listOf("still.heic"), accepted.filter { it.isHeic }.map { it.name })
        for (bytes in listOf(byteArrayOf(), "not a photo".toByteArray(), heic("heic", "hevc"), heic("mif1", "avif"),
            heic("heic", "mif1").copyOf(19))) {
            assertThrows(GalleryException::class.java) { UploadFile("invalid", bytes).validate() }
        }
        val atLimit = ByteArray(MAX_PHOTO_BYTES).apply { jpeg.copyInto(this) }
        UploadFile("limit", atLimit).validate()
        assertThrows(GalleryException::class.java) { UploadFile("oversized", atLimit.copyOf(MAX_PHOTO_BYTES + 1)).validate() }
    }
}
