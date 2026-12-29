package online.iric.galleb.gallery

import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class SearchTest {
    private val demo = sampleGallery("Demo Admin", "demo.admin@example.com", today = LocalDate.parse("2026-12-10"))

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
        val trips = listOf(
            "Bridge at noon", "River bend", "Sandstone towers", "Harbor lights", "White cliffs", "Midnight sun", "First snow",
        )
        val film = listOf(
            "Victoria and Rex", "Phil and Jay", "Rex and Jay", "Ellie", "All five", "All five again", "Looking up", "Ellie at the back",
        ).map { "$it.webp" }
        assertEquals(listOf("Road to Šarac", "Vineyards", "Lake in the fog", "Chestnut woods").sorted(), found(SearchQuery(albumId = albumId("Autumn in Šarac"))).sorted())
        assertEquals(listOf("Morning hills", "Pine ridge"), found(SearchQuery(from = "2026-08-14", to = "2026-08-14")))
        assertEquals(listOf("Lake in the fog", "Vineyards"), found(SearchQuery(from = "2025-10-12", to = "2025-12-31")))
        // Of this one only the month is known.
        assertEquals(listOf("Old postcard"), found(SearchQuery(from = "1998-07-20", to = "1998-07-21")))
        assertEquals(listOf("Old postcard"), found(SearchQuery(to = "2000-01-01")))
        assertEquals(listOf("Morning hills", "Pine ridge", "Road to Šarac", "Chestnut woods"), found(SearchQuery(uploaderId = nora)))
        assertEquals(listOf("Way home", "Vineyards") + film + trips + "Found in a box", found(SearchQuery(uploaderId = self)))
        assertEquals(listOf("Lakeside", "Lake in the fog"), found(SearchQuery(tag = "lake")))
        assertEquals(listOf("Lake in the fog"), found(SearchQuery(camera = "Samplecam Pocket")))
        assertEquals(listOf("Road to Šarac", "Chestnut woods") + trips, found(SearchQuery(hasLocation = true)))
        assertEquals(listOf("Lakeside"), found(SearchQuery(isFavorite = true)))
        assertEquals(
            listOf("Road to Šarac"),
            found(SearchQuery("sarac", from = "2025-10-01", uploaderId = nora, tag = "Hills", camera = "samplecam one", hasLocation = true)),
        )
        assertEquals(emptyList<String>(), found(SearchQuery(tag = "Lake", hasLocation = true)))
        assertEquals(emptyList<String>(), found(SearchQuery(albumId = "unknown")))
    }

    @Test
    fun `a person is searched for in one album, also when another album has the same name`() = runBlocking {
        suspend fun people(albumId: String = "") = demo.searchChoices(albumId).choices.people
        val weekend = albumId("Sample weekend")
        val autumn = albumId("Autumn in Šarac")
        assertEquals(listOf("Grandma Ida", "Luka", "Nora", "Nora", "Victoria"), people().map { it.name })
        val other = people(autumn).single()
        assertEquals("Nora" to autumn, other.name to other.albumId)
        val nora = people(weekend).first { it.name == "Nora" }
        assertEquals(listOf("Morning hills", "Pine ridge", "Evening walk"), found(SearchQuery(personId = nora.id)))
        assertEquals(listOf("Morning hills"), found(SearchQuery("sunrise", personId = nora.id, tag = "Hills")))
        assertEquals(emptyList<String>(), found(SearchQuery(personId = nora.id, albumId = autumn)))
        assertEquals(listOf("Chestnut woods"), found(SearchQuery(personId = other.id)))
        // Names are only found with the filter.
        assertEquals(emptyList<String>(), found(SearchQuery("Ida")))

        val ida = people().first { it.name == "Grandma Ida" }
        demo.deletePhoto(weekend, demo.searchPhotos(SearchQuery(personId = ida.id)).photos.single().photo.id)
        assertEquals(emptyList<String>(), found(SearchQuery(personId = ida.id)))
        assertEquals(listOf("Luka", "Nora"), people(weekend).map { it.name })

        val connectedWeekend = people(weekend).first { it.name == "Nora" }
        val connectedAutumn = people(autumn).single()
        demo.faces.join(weekend, connectedWeekend.id, PersonPlace(autumn, connectedAutumn.id))
        demo.faces.rename(autumn, connectedAutumn.id, "Mum")
        val grouped = people().single { it.name == "Nora" }
        assertEquals(1, people().count { it.name == "Nora" })
        assertEquals(setOf(weekend, autumn), grouped.people.map { it.albumId }.toSet())
        assertEquals(listOf("Morning hills", "Pine ridge", "Chestnut woods"), found(SearchQuery(personId = grouped.id)))
        assertEquals(listOf("Chestnut woods"), found(SearchQuery(albumId = autumn, personId = connectedWeekend.id)))
        val local = people(autumn).single()
        assertEquals("Mum", local.name)
        assertEquals(listOf("Chestnut woods"), found(SearchQuery(albumId = autumn, personId = local.id)))

        demo.faces.separate(weekend, connectedWeekend.id)
        assertEquals(listOf("Mum", "Nora"), people().filter { it.id in listOf(connectedWeekend.id, connectedAutumn.id) }
            .map { it.name }.sorted())
        assertEquals(listOf("Morning hills", "Pine ridge"), found(SearchQuery(personId = connectedWeekend.id)))
        assertEquals(listOf("Chestnut woods"), found(SearchQuery(personId = connectedAutumn.id)))
    }

    @Test
    fun `offers what the photos have, for one album or for all`() = runBlocking {
        val all = demo.searchChoices("").choices
        assertEquals(listOf("City", "Coast", "Fog", "Hills", "Lake", "Pines", "Road", "Sunrise", "Swimming", "Woods"), all.tags)
        assertEquals(listOf("Samplecam One", "Samplecam Pocket"), all.cameras)
        assertEquals(3, all.uploaders.size)
        val weekend = demo.searchChoices(albumId("Sample weekend")).choices
        assertEquals(listOf("Hills", "Lake", "Pines", "Sunrise", "Swimming"), weekend.tags)
        assertEquals(emptyList<String>(), weekend.cameras)
        assertEquals(SearchChoices(tags = listOf("Čaj", "Lake")), SearchChoices(listOf("Lake")) + SearchChoices(listOf("LAKE", "Čaj")))
        val joined = SearchChoices(people = listOf(AlbumPerson(
            "shared", "Nora", "one", listOf(
                AlbumPersonPart("n1", "Nora", "one", 2),
                AlbumPersonPart("n2", "Mum", "two", 0),
            ),
        ))) + SearchChoices(people = listOf(AlbumPerson(
            "shared", "Mum", "two", listOf(
                AlbumPersonPart("n1", "Nora", "one", 0),
                AlbumPersonPart("n2", "Mum", "two", 1),
            ),
        )))
        assertEquals(
            listOf(AlbumPerson(
                "shared", "Nora", "one",
                listOf(AlbumPersonPart("n1", "Nora", "one", 2), AlbumPersonPart("n2", "Mum", "two", 1)),
            )),
            joined.people,
        )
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
