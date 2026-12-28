package online.iric.galleb.gallery

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.core.graphics.createBitmap
import java.io.ByteArrayOutputStream
import java.util.UUID
import kotlin.math.min

/** The demo with one album already in it, which fictional people share. It has the same photos as on the website. */
fun sampleGallery(name: String, email: String) = DemoGallery(name, email).apply {
    val nora = contributor("Nora Sample", "nora@example.com")
    val luka = contributor("Luka Sample", "luka@example.com")
    addSample(
        AlbumInput("Sample weekend", "Drawn pictures from fictional people.", "Sampleton", ""),
        others = listOf(nora, luka),
        photos = listOf(
            Landscape(1200, 800, sky = 0xFFF7CFA8, sun = 0xFFFFF4D6, hills = 0xFF8A6F8F, ground = 0xFF4D5B4A)
                .photo("Morning hills.jpg", "2026-08-14", "2026-08-16T09:12:00Z", nora.asUploader()),
            Landscape(800, 1100, sky = 0xFFA9D3EA, sun = 0xFFFFF8DC, hills = 0xFF4F7F86, ground = 0xFF2F5D3A)
                .photo("Pine ridge.jpg", "2026-08-14", "2026-08-16T09:13:00Z", nora.asUploader()),
            Landscape(1200, 800, sky = 0xFF5A4A78, sun = 0xFFF6B26B, hills = 0xFF33304F, ground = 0xFF1D2433)
                .photo("Evening walk.jpg", "2026-08-15", "2026-08-17T18:40:00Z", luka.asUploader()),
            Landscape(1000, 800, sky = 0xFFCFE8EF, sun = 0xFFFFE9A8, hills = 0xFF7FA08A, ground = 0xFF3F7EA6)
                .photo("Lakeside.jpg", "2026-08-15", "2026-08-17T18:41:00Z", luka.asUploader()),
            Landscape(1200, 700, sky = 0xFFE8D5E0, sun = 0xFFFFFFFF, hills = 0xFFA07A8C, ground = 0xFF6B8056)
                .photo("Way home.jpg", "2026-08-16", "2026-08-18T07:05:00Z", self),
            // As in galleries with photos from before uploaders were recorded.
            Landscape(1100, 800, sky = 0xFFE6DCC3, sun = 0xFFF3ECD8, hills = 0xFFA8987A, ground = 0xFF7D6F55)
                .photo("Old postcard.jpg", "1998-07", "2026-08-18T07:06:00Z", uploader = null),
        ),
    )
    addSampleResponses(
        "Morning hills.jpg",
        listOf(Reaction("❤️", luka.asUploader()), Reaction("🎉", nora.asUploader())),
        listOf(
            SampleComment(luka.asUploader(), "The colors were exactly like this. Was it really only six o'clock?", "2026-08-16T10:02:00Z"),
            SampleComment(nora.asUploader(), "Ten past six. You were still asleep in the tent!", "2026-08-16T10:15:00Z"),
        ),
    )
    addSampleResponses("Evening walk.jpg", listOf(Reaction("😮", nora.asUploader())))
    addSampleResponses(
        "Lakeside.jpg",
        listOf(Reaction("❤️", nora.asUploader())),
        listOf(SampleComment(nora.asUploader(), "Let's go back there next summer.", "2026-08-18T20:31:00Z")),
    )
    addSampleResponses("Way home.jpg", listOf(Reaction("😢", luka.asUploader())))
}

private fun contributor(name: String, email: String) =
    Member(UUID.randomUUID().toString(), name, email, Role.Contributor, isSelf = false, etag = "")

private fun Member.asUploader() = Uploader(id, name)

/** A drawn picture, so that the demo needs neither real photos nor the network. */
private class Landscape(
    val width: Int,
    val height: Int,
    val sky: Long,
    val sun: Long,
    val hills: Long,
    val ground: Long,
) {
    fun photo(name: String, date: String, uploadedAt: String, uploader: Uploader?): SamplePhoto {
        val photo = Photo(
            UUID.randomUUID().toString(), name, canDelete = true, contentType = "image/jpeg",
            date = date, uploadedAt = uploadedAt, width = width, height = height, uploader = uploader,
        )
        return SamplePhoto(photo) {
            val bytes = draw()
            StoredFile(PhotoDetails(name, "image/jpeg", bytes.size.toLong(), width, height, emptyList()), bytes)
        }
    }

    private fun draw(): ByteArray {
        val bitmap = createBitmap(width, height)
        val canvas = Canvas(bitmap)
        val w = width / 100f
        val h = height / 100f
        canvas.drawColor(sky.toInt())
        canvas.drawCircle(70 * w, 28 * h, 9 * min(w, h), paint(sun))
        canvas.drawPath(area(65 * h) {
            lineTo(28 * w, 36 * h)
            lineTo(50 * w, 60 * h)
            lineTo(74 * w, 42 * h)
            lineTo(100 * w, 66 * h)
        }, paint(hills))
        canvas.drawPath(area(74 * h) { quadTo(50 * w, 62 * h, 100 * w, 78 * h) }, paint(ground))
        return ByteArrayOutputStream().also {
            bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it)
            bitmap.recycle()
        }.toByteArray()
    }

    /** Everything below the [edge], which begins at the left side at [top]. */
    private fun area(top: Float, edge: Path.() -> Unit) = Path().apply {
        moveTo(0f, top)
        edge()
        lineTo(width.toFloat(), height.toFloat())
        lineTo(0f, height.toFloat())
        close()
    }

    private fun paint(color: Long) = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = color.toInt() }
}
