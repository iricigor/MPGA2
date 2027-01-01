package online.iric.galleb.ui

import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.Photo
import org.junit.Assert.assertSame
import org.junit.Test

class ArrangedPhotosTest {
    private val listed = listOf(
        Photo("a", "", captured = "2026-07-01 18:30", width = 40, height = 30, editVersion = 0, details = DetailsState.Missing),
        Photo("b", "", date = "2026-07", editVersion = 2, shownWidth = 20, shownHeight = 30, details = DetailsState.Missing),
    )

    private fun arrangedAfter(latest: List<Photo>) = ArrangedPhotos().run {
        update(listed)
        update(latest)
    }

    @Test
    fun `stays the same list while only details arrive`() {
        val detailed = listed.map { it.copy(name = "${it.id}.jpg", canDelete = true, isFavorite = true, details = DetailsState.Complete) }
        assertSame(listed, arrangedAfter(detailed))
        assertSame("An older service tells no version", listed, arrangedAfter(listOf(listed[0].copy(editVersion = null), listed[1])))
    }

    @Test
    fun `takes the latest photos as soon as one of them needs another place`() {
        val changes = listOf<Photo.() -> Photo>(
            { copy(id = "c") }, { copy(date = "2026-07-02") }, { copy(captured = "2026-07-02 08:00") },
            { copy(fileDate = "2026-07-02T08:00:00.000Z") }, { copy(uploadedAt = "2026-07-02T08:00:00.000Z") },
            { copy(width = 41) }, { copy(height = 31) }, { copy(shownWidth = 21) }, { copy(shownHeight = 31) }, { copy(editVersion = 3) },
        )
        val others = changes.map { change -> listOf(listed[0], listed[1].change()) }
        for (latest in others + listOf(listed.reversed(), listed.take(1), listed + Photo("c", "c.jpg"))) {
            assertSame("$latest", latest, arrangedAfter(latest))
        }
    }
}
