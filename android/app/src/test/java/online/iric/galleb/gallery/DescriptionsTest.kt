package online.iric.galleb.gallery

import org.junit.Assert.assertEquals
import org.junit.Test

class DescriptionsTest {
    private val known = tagsOf(
        listOf(
            tagged("Lake", "Boat trip"),
            tagged("lake", "Evening light"),
            Photo("listed", "", details = DetailsState.Missing, listedTags = listOf("LAKE", "Island")),
            Photo("old", "old.jpg"),
        ),
    )

    @Test
    fun `takes tags that differ in letter case or spaces for the same`() {
        assertEquals(listOf("Lake", "Boat trip", "Evening light", "Island"), known)
        assertEquals(listOf("Sea", "Boat trip", "Čamac"), addTags(listOf("Sea"), " boat   TRIP , sea,, Čamac, C\u030Camac", known))
    }

    @Test
    fun `suggests what the album uses, first the tags that begin like the typed text`() {
        assertEquals(listOf("Lake", "Boat trip", "Evening light", "Island"), suggestTags(known, emptyList(), ""))
        assertEquals(listOf("Lake", "Evening light", "Island"), suggestTags(known, emptyList(), "L"))
        assertEquals(listOf("Evening light"), suggestTags(known, listOf("lake"), " LI"))
        assertEquals(emptyList<String>(), suggestTags(known, emptyList(), "snow"))
    }

    private fun tagged(vararg tags: String) = Photo(tags.first(), "photo.jpg", description = Description(tags = tags.toList()))
}
