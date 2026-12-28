package online.iric.galleb.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import online.iric.galleb.ui.theme.palette

/** The line is in the middle of the narrowest margin of a page, so that it takes no room from the covers. */
private val DISTANCE = 8.dp
private val LINE = 2.dp
private val MONTH = 6.dp
private val YEAR = 10.dp

/**
 * Draws the part of the timeline next to a heading, with the circle of its period.
 *
 * @param isFirst whether the line begins here.
 * @param startsYear whether the circle stands out.
 * @param above the space between the previous item and the heading, which the line crosses.
 * @param below the same for the next item.
 */
@Composable
fun Modifier.timelinePoint(isFirst: Boolean, startsYear: Boolean, above: Dp, below: Dp): Modifier {
    val line = palette.controlBorder
    val circle = if (startsYear) palette.accent else line
    return drawBehind {
        val top = if (isFirst) center.y else -above.roundToPx().toFloat()
        drawLine(line, 0f, top, size.height + below.roundToPx())
        drawCircle(circle, (if (startsYear) YEAR else MONTH).toPx() / 2, Offset(lineCenter(0f), center.y))
    }
}

/**
 * Draws the part of the timeline next to a row of albums. The albums of a row differ in height, so each of them draws
 * it, and the tallest one reaches the next row.
 *
 * @param start how far the album is from the first one in its row, in pixels.
 */
@Composable
fun Modifier.timelineLine(start: Int): Modifier {
    val color = palette.controlBorder
    return drawBehind { drawLine(color, start.toFloat(), 0f, size.height) }
}

private fun DrawScope.drawLine(color: Color, start: Float, top: Float, bottom: Float) {
    val width = LINE.roundToPx().toFloat()
    drawRect(color, Offset(lineCenter(start) - width / 2, top), Size(width, bottom - top))
}

/** On whole pixels, so that the parts of the line look the same where several albums draw it. */
private fun DrawScope.lineCenter(start: Float): Float {
    val half = LINE.roundToPx() / 2f
    val distance = start + (DISTANCE.toPx() - half).roundToInt() + half
    return if (layoutDirection == LayoutDirection.Rtl) size.width + distance else -distance
}
