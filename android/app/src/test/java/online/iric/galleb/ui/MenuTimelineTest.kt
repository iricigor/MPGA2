package online.iric.galleb.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class MenuTimelineTest {
    private val months = listOf("2026-06", "2026-02", "2025-12", "1987", null).map { MonthCount(it, 2) }

    /** The rows in short, where a star is the month that the page shows. */
    private fun rows(shown: ShownMonth? = null, chosen: Map<String, Boolean> = emptyMap()) =
        timelineRows(months, shown, chosen).map { row ->
            when (row) {
                is TimelineRow.Year -> "${row.year} (${row.count})"
                is TimelineRow.Month -> "${row.month.key}${if (row.isShown) "*" else ""}"
            }
        }

    @Test
    fun `opens the first year when the page shows no month`() {
        assertEquals(listOf("2026 (4)", "2026-06", "2026-02", "2025 (2)", "1987 (2)", "null"), rows())
    }

    @Test
    fun `opens the year of the shown month and marks it`() {
        assertEquals(listOf("2026 (4)", "2025 (2)", "2025-12*", "1987 (2)", "null"), rows(ShownMonth("2025-12")))
        assertEquals(listOf("2026 (4)", "2026-06", "2026-02", "2025 (2)", "1987 (2)", "null*"), rows(ShownMonth(null)))
    }

    @Test
    fun `keeps the years that the user opened or closed`() {
        val chosen = mapOf("2026" to true, "2025" to false)
        assertEquals(
            listOf("2026 (4)", "2026-06", "2026-02", "2025 (2)", "1987 (2)", "null"),
            rows(ShownMonth("2025-12"), chosen),
        )
    }
}
