package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class SearchTest {
    private val demo = sampleGallery("Demo Admin", "demo.admin@example.com")

    private fun found(query: SearchQuery) = runBlocking { demo.searchPhotos(query).photos.map { it.photo.name.removeSuffix(".jpg") } }

    private fun albumId(title: String) = runBlocking { demo.albumListing().items.first { it.title == title }.id }

    @Test
    fun `leaves out capital letters and accents like the gallery service`() {
        assertEquals("sarac cczd", fold("Šarac ČĆŽĐ"))
        assertEquals("lodz, strasse, aero, istanbul", fold("Łódź, Straße, Ærø, İstanbul"))
        assertEquals(listOf("sarac", "lake"), searchWords("  Šarac\tLAKE "))
    }

    @Test
    fun `finds words in titles, names, captions, tags and cameras of the demo`() {
        val autumn = listOf("Road to Šarac", "Chestnut woods", "Lake in the fog", "Vineyards")
        assertEquals(autumn, found(SearchQuery("autumn sarac")))
        assertEquals(listOf("Lake in the fog"), found(SearchQuery("SARAC lake")))
        assertEquals(listOf("Chestnut woods"), found(SearchQuery("pockets")))
        assertEquals(listOf("Pine ridge"), found(SearchQuery("pines")))
        assertEquals(listOf("Road to Šarac", "Chestnut woods"), found(SearchQuery("samplecam one")))
        assertEquals(emptyList<String>(), found(SearchQuery("lake pines")))
        // The words in the album page's description are no longer about one photo.
        assertEquals(emptyList<String>(), found(SearchQuery("fictional")))
    }

    @Test
    fun `each filter of the demo works alone and together with others`() = runBlocking {
        val people = demo.searchChoices("").choices.uploaders
        val nora = people.first { it.name.startsWith("Nora") }.id
        val self = people.first { it.isSelf }.id
        assertEquals(listOf("Road to Šarac", "Vineyards", "Lake in the fog", "Chestnut woods").sorted(), found(SearchQuery(albumId = albumId("Autumn in Šarac"))).sorted())
        assertEquals(listOf("Morning hills", "Pine ridge"), found(SearchQuery(from = "2026-08-14", to = "2026-08-14")))
        assertEquals(listOf("Lake in the fog", "Vineyards"), found(SearchQuery(from = "2025-10-12", to = "2025-12-31")))
        // Of this one only the month is known.
        assertEquals(listOf("Old postcard"), found(SearchQuery(from = "1998-07-20", to = "1998-07-21")))
        assertEquals(listOf("Old postcard"), found(SearchQuery(to = "2000-01-01")))
        assertEquals(listOf("Morning hills", "Pine ridge", "Road to Šarac", "Chestnut woods"), found(SearchQuery(uploaderId = nora)))
        assertEquals(listOf("Way home", "Vineyards"), found(SearchQuery(uploaderId = self)))
        assertEquals(listOf("Lakeside", "Lake in the fog"), found(SearchQuery(tag = "lake")))
        assertEquals(listOf("Lake in the fog"), found(SearchQuery(camera = "Samplecam Pocket")))
        assertEquals(listOf("Road to Šarac", "Chestnut woods"), found(SearchQuery(hasLocation = true)))
        assertEquals(listOf("Lakeside"), found(SearchQuery(isFavorite = true)))
        assertEquals(
            listOf("Road to Šarac"),
            found(SearchQuery("sarac", from = "2025-10-01", uploaderId = nora, tag = "Hills", camera = "samplecam one", hasLocation = true)),
        )
        assertEquals(emptyList<String>(), found(SearchQuery(tag = "Lake", hasLocation = true)))
        assertEquals(emptyList<String>(), found(SearchQuery(albumId = "unknown")))
    }

    @Test
    fun `offers what the photos have, for one album or for all`() = runBlocking {
        val all = demo.searchChoices("").choices
        assertEquals(listOf("Fog", "Hills", "Lake", "Pines", "Road", "Sunrise", "Swimming", "Woods"), all.tags)
        assertEquals(listOf("Samplecam One", "Samplecam Pocket"), all.cameras)
        assertEquals(3, all.uploaders.size)
        val weekend = demo.searchChoices(albumId("Sample weekend")).choices
        assertEquals(listOf("Hills", "Lake", "Pines", "Sunrise", "Swimming"), weekend.tags)
        assertEquals(emptyList<String>(), weekend.cameras)
        assertEquals(SearchChoices(tags = listOf("Čaj", "Lake")), SearchChoices(listOf("Lake")) + SearchChoices(listOf("LAKE", "Čaj")))
    }

    @Test
    fun `tidies a query and names its filters`() {
        val query = SearchQuery("  lake ", from = "2026-08-15", to = "2026-08-01", tag = " Lake ").tidy()
        assertEquals(SearchQuery("lake", from = "2026-08-01", to = "2026-08-15", tag = "Lake"), query)
        assertEquals(listOf(SearchFilter.Period, SearchFilter.Tag), query.filters)
        assertEquals(SearchQuery("lake", tag = "Lake"), SearchFilter.Period.without(query))
        assertEquals(SearchQuery("lake"), query.withoutFilters())
        assertEquals(SearchQuery(), SearchQuery(from = "2026-02-30", to = "soon").tidy())
    }
}
