package online.iric.galleb.gallery

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import kotlin.math.min
import kotlin.math.roundToInt

private const val INK = 0xFF2B2320

/** Fictional people who appear in the drawn photos of the demo. */
internal enum class Look(
    val title: String, val skin: Long, val hair: Long, val clothes: Long, val hasLongHair: Boolean = false,
) {
    Nora("Nora", skin = 0xFFF0C5A3, hair = 0xFF7A3B1E, clothes = 0xFFC8553D, hasLongHair = true),
    Luka("Luka", skin = 0xFFD9A378, hair = 0xFF2B2320, clothes = 0xFF3D6FA8),
    Ida("Grandma Ida", skin = 0xFFF3D3BB, hair = 0xFFE4E2DF, clothes = 0xFF7D5A96),
}

/** Somebody in a drawn photo: where the middle of the face is, and its [radius] relative to the shorter side. */
internal class Figure(val look: Look, val x: Double, val y: Double, val radius: Double) {
    /** The part of the photo that shows the face and the hair. */
    fun face(width: Int, height: Int): FaceArea {
        val r = radius * min(width, height)
        return FaceArea(x - 1.35 * r / width, y - 1.5 * r / height, 2.7 * r / width, 2.8 * r / height)
    }

    /** Draws the person from the head down to the lower edge of the photo. */
    fun draw(canvas: Canvas) {
        val bottom = canvas.height.toFloat()
        val r = (radius * min(canvas.width, canvas.height)).roundToInt().toFloat()
        val cx = (x * canvas.width).roundToInt().toFloat()
        val cy = (y * canvas.height).roundToInt().toFloat()
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        fun dot(across: Float, down: Float, size: Float, color: Long) {
            paint.color = color.toInt()
            canvas.drawCircle(cx + across * r, cy + down * r, size * r, paint)
        }

        if (look.hasLongHair) {
            paint.color = look.hair.toInt()
            canvas.drawRect(cx - 1.2f * r, cy - 0.2f * r, cx + 1.2f * r, cy + 1.7f * r, paint)
        }
        paint.color = look.clothes.toInt()
        canvas.drawPath(Path().apply {
            moveTo(cx - 1.8f * r, bottom)
            lineTo(cx - 1.8f * r, cy + 2.6f * r)
            quadTo(cx - 1.7f * r, cy + 1.3f * r, cx, cy + 1.2f * r)
            quadTo(cx + 1.7f * r, cy + 1.3f * r, cx + 1.8f * r, cy + 2.6f * r)
            lineTo(cx + 1.8f * r, bottom)
            close()
        }, paint)
        dot(0f, -0.2f, 1.2f, look.hair)
        dot(0f, 0.1f, 1f, look.skin)
        dot(-0.35f, 0f, 0.1f, INK)
        dot(0.35f, 0f, 0.1f, INK)
        paint.apply {
            color = INK.toInt()
            style = Paint.Style.STROKE
            strokeWidth = 0.1f * r
            strokeCap = Paint.Cap.ROUND
        }
        canvas.drawPath(Path().apply {
            moveTo(cx - 0.4f * r, cy + 0.45f * r)
            quadTo(cx, cy + 0.85f * r, cx + 0.4f * r, cy + 0.45f * r)
        }, paint)
    }
}
