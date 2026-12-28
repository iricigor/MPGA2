package online.iric.galleb.gallery

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoFacesTest {
    private val demo = DemoGallery("Demo Admin", "demo.admin@example.com", capacity = 100, render = { _, _, _ -> EditedPicture(ByteArray(1), 1, 1) }) { file ->
        PhotoDetails(file.name, "image/jpeg", file.bytes.size.toLong(), 4, 3, emptyList())
    }
    private val faces = demo.faces
    private val album = runBlocking { demo.createAlbum(AlbumInput("Split", "", "", "")).id }
    private val area = FaceArea(0.1, 0.2, 0.2, 0.3)
    private val larger = FaceArea(0.5, 0.2, 0.3, 0.3)
    private var requests = 0

    @Test
    fun `the same name is the same person within an album and somebody else in another one`() = runBlocking {
        val (a, b) = photos(2)
        tag(a, " Nora  Reed ", area)
        tag(b, "nora reed", larger)
        tag(b, "Luka")
        assertEquals(listOf("Nora Reed" to 2, "Luka" to 1), people())
        val nora = faces.people(album).first()
        assertEquals(FacePhoto(b, larger), nora.face)
        assertEquals(listOf(a, b), faces.person(album, nora.id).photoIds)

        val other = demo.createAlbum(AlbumInput("Rome", "", "", "")).id
        assertEquals(emptyList<Person>(), faces.people(other))
        assertEquals(404, failure { faces.person(other, nora.id) }.status)
        assertEquals(404, failure { faces.tags(other, a) }.status)
        assertEquals(400, failure { tag(a, "  ") }.status)
        assertEquals(400, failure { tag(a, "x".repeat(81)) }.status)
    }

    @Test
    fun `a person is mentioned once in a photo, and an area completes the mention`() = runBlocking {
        val (a) = photos(1)
        val first = tag(a, "Nora").single().id
        assertEquals(listOf("Nora" to null), shown(tag(a, "Nora")))
        val marked = tag(a, "Nora", area)
        assertEquals(listOf("Nora" to area), shown(marked))
        assertEquals(first, marked.single().id)
        assertEquals(listOf("Nora" to area), shown(tag(a, "Nora")))
        // A mirror can show somebody twice.
        assertEquals(2, tag(a, "Nora", larger).size)
        faces.addTag(album, a, "Luka", null, "lost answer")
        assertEquals(3, faces.addTag(album, a, "Luka", null, "lost answer").tags.size)
        assertEquals("Ida" to larger, shown(faces.changeTag(album, a, first, "Ida", larger).tags).first())
        assertEquals(404, failure { faces.changeTag(album, a, "gone", "Ida", null) }.status)
    }

    @Test
    fun `faces stay on the right places while their photo is edited`() = runBlocking {
        val (photo) = photos(1)
        val nora = FaceArea(0.1, 0.2, 0.1, 0.2)
        val luka = FaceArea(0.8, 0.6, 0.1, 0.2)
        tag(photo, "Nora", nora)
        val lukasTag = tag(photo, "Luka", luka).last().id
        suspend fun shown() = faces.tags(album, photo).map { Triple(it.person.name, it.area, it.hidden) }

        demo.editPhoto(album, photo, NO_EDIT.copy(turns = 1), 0)
        assertEquals(
            listOf(Triple("Nora", FaceArea(0.6, 0.1, 0.2, 0.1), false), Triple("Luka", FaceArea(0.2, 0.8, 0.2, 0.1), false)), shown(),
        )
        demo.editPhoto(album, photo, NO_EDIT.copy(crop = FaceArea(0.0, 0.0, 0.5, 1.0)), 1)
        assertEquals(listOf(Triple("Nora", FaceArea(0.2, 0.2, 0.2, 0.2), false), Triple("Luka", null, true)), shown())
        val people = faces.people(album).associateBy { it.name }
        assertEquals(1, people["Luka"]?.photoCount)
        assertEquals(FacePhoto(photo, FaceArea(0.2, 0.2, 0.2, 0.2), editVersion = 2), people["Nora"]?.face)
        // A face that is marked on the edited photo is right on the original too, unless somebody else edited it meanwhile.
        assertEquals(PHOTO_EDITED, failure { faces.addTag(album, photo, "Ida", area, "old", editVersion = 1) }.code)
        faces.addTag(album, photo, "Ida", FaceArea(0.6, 0.4, 0.2, 0.2), "new", editVersion = 2)
        faces.changeTag(album, photo, lukasTag, "Luka R.", null, editVersion = 2)

        demo.editPhoto(album, photo, null, 2)
        assertEquals(
            listOf(Triple("Nora", nora, false), Triple("Luka R.", luka, false), Triple("Ida", FaceArea(0.3, 0.4, 0.1, 0.2), false)),
            shown(),
        )
    }

    @Test
    fun `renaming, merging and deleting reach every photo, also in the recycle bin`() = runBlocking {
        val (a, b, c) = photos(3)
        for (photo in listOf(a, b, c)) tag(photo, "Nora", area)
        tag(b, "Nora R.", larger)
        tag(c, "Nora R.")
        demo.deletePhoto(album, c)
        assertEquals(listOf("Nora" to 2, "Nora R." to 1), people())
        assertEquals(404, failure { faces.tags(album, c) }.status)

        assertEquals(PhotoFaces.NAME_TAKEN, failure { faces.rename(album, find("Nora R."), "NORA") }.code)
        assertEquals("nora", faces.rename(album, find("Nora"), "nora").name)
        val merged = faces.merge(album, find("Nora R."), find("nora"))
        assertEquals("nora" to listOf(a, b), merged.name to merged.photoIds)
        demo.restorePhoto(album, c)
        assertEquals(listOf("nora" to 3), people())
        assertEquals(listOf("nora" to area, "nora" to larger), shown(faces.tags(album, b)))
        assertEquals(listOf("nora" to area), shown(faces.tags(album, c)))

        demo.deletePhoto(album, c)
        faces.remove(album, find("nora"))
        demo.restorePhoto(album, c)
        assertEquals(emptyList<Pair<String, Int>>(), people())
        assertEquals(emptyList<FaceTag>(), faces.tags(album, c))
    }

    @Test
    fun `people leave with their last photo`() = runBlocking {
        val (a, b) = photos(2)
        tag(a, "Nora")
        val luka = tag(b, "Luka").single()
        demo.deletePhoto(album, a)
        assertEquals(listOf("Luka" to 1, "Nora" to 0), people())
        demo.deletePermanently(album, a)
        assertEquals(listOf("Luka" to 1), people())
        faces.removeTag(album, b, luka.id)
        assertEquals(emptyList<Pair<String, Int>>(), people())
    }

    @Test
    fun `a photo that moves to another album leaves its people behind`() = runBlocking {
        val (a, b) = photos(2)
        tag(a, "Nora", area)
        tag(b, "Nora")
        tag(a, "Luka")
        val other = demo.createAlbum(AlbumInput("Rome", "", "", "")).id
        demo.movePhotos(album, listOf(a), other)
        assertEquals(listOf("Nora" to 1), people())
        assertEquals(emptyList<Person>(), faces.people(other))
        val arrived = demo.photos(other).single().id
        assertEquals(emptyList<FaceTag>(), faces.tags(other, arrived))
        // Coming back does not bring the names back.
        demo.movePhotos(other, listOf(arrived), album)
        assertEquals(listOf("Nora" to 1), people())
    }

    @Test
    fun `the demo starts with fictional people, some of them not tagged yet`() = runBlocking {
        val demo = sampleGallery("Demo Admin", "demo.admin@example.com")
        val album = demo.albumListing().items.first { it.title == "Sample weekend" }
        assertEquals(DemoFaces.RULES, album.details?.faces)
        val people = demo.faces.people(album.id)
        assertEquals(listOf("Luka" to 3, "Nora" to 3, "Grandma Ida" to 1), people.map { it.name to it.photoCount })
        assertTrue(people.all { it.face?.area != null })
        val tags = demo.photos(album.id).associate { photo -> photo.name to demo.faces.tags(album.id, photo.id).map { it.person.name } }
        assertEquals(
            mapOf(
                "Morning hills.jpg" to listOf("Nora", "Luka"), "Pine ridge.jpg" to listOf("Nora"),
                "Evening walk.jpg" to listOf("Nora", "Luka", "Grandma Ida"), "Lakeside.jpg" to listOf("Luka"),
                "Way home.jpg" to emptyList(), "Old postcard.jpg" to emptyList(),
            ),
            tags,
        )
        // Names belong to one album, so the other album has a Nora of its own.
        val other = demo.albumListing().items.first { it.title != "Sample weekend" }
        val nora = demo.faces.people(other.id).single()
        assertEquals("Nora" to 1, nora.name to nora.photoCount)
        assertTrue(people.none { it.id == nora.id })
    }

    @Test
    fun `connected people have one page, with the photos of all albums`() = runBlocking {
        val rome = album("Rome")
        val (a) = photos(1)
        val (b, c) = photos(2, rome)
        tag(a, "Nora", area)
        tag(b, "mum", larger, rome)
        tag(c, "mum", null, rome)
        val offer = faces.offers(album).single()
        assertEquals(Triple("mum", listOf("Rome"), FacePhoto(b, larger)), Triple(offer.name, offer.albums, offer.face))
        assertEquals(listOf(offer), faces.offers(album, find("Nora")))

        val connected = faces.join(album, find("Nora"), offer.place).connected!!
        assertEquals("mum" to 3, connected.name to connected.photoCount)
        assertEquals(ConnectedFace(rome, b, larger), connected.face)
        assertEquals(listOf("Split" to listOf(a), "Rome" to listOf(b, c)), connected.people.map { it.albumTitle to it.photoIds })
        assertEquals(listOf("Rome", "Split"), faces.person(rome, find("mum", rome)).connected?.people?.map { it.albumTitle })
        assertEquals(emptyList<Offer>(), faces.offers(album) + faces.offers(album, find("Nora")))

        assertEquals(1, faces.separate(album, find("Nora")).connected?.people?.size)
        assertEquals(1, faces.person(rome, find("mum", rome)).connected?.people?.size)
        assertEquals(listOf("Nora" to 1), people())
    }

    @Test
    fun `nobody becomes two people of one album`() = runBlocking {
        val rome = album("Rome")
        val oslo = album("Oslo")
        val (a) = photos(1)
        val (b) = photos(1, rome)
        val (c) = photos(1, oslo)
        tag(a, "Nora")
        tag(a, "Ida")
        tag(b, "Nora", null, rome)
        tag(c, "Ida", null, oslo)
        faces.join(album, find("Nora"), PersonPlace(rome, find("Nora", rome)))
        faces.join(oslo, find("Ida", oslo), PersonPlace(album, find("Ida")))
        val refused = failure { faces.join(rome, find("Nora", rome), PersonPlace(oslo, find("Ida", oslo))) }
        assertEquals(409 to PhotoFaces.CONNECT_CONFLICT, refused.status to refused.code)
        assertTrue(refused.message, "“Split”" in refused.message.orEmpty())
        // Merging the two in that album connects everybody.
        faces.merge(album, find("Ida"), find("Nora"))
        assertEquals(listOf("Oslo", "Rome", "Split"), faces.person(oslo, find("Ida", oslo)).connected?.people?.map { it.albumTitle })
    }

    @Test
    fun `tagging can connect at once, also with somebody who has another name here`() = runBlocking {
        val rome = album("Rome")
        val (a, b) = photos(2)
        val (c) = photos(1, rome)
        tag(c, "mum", null, rome)
        val mum = PersonPlace(rome, find("mum", rome))
        faces.addTag(album, a, "Nora", area, "1", join = mum)
        assertEquals(2, faces.person(album, find("Nora")).connected?.people?.size)
        faces.addTag(album, b, "mum", area, "2", join = mum)
        assertEquals(listOf("Nora" to 2), people())
    }

    @Test
    fun `corrects who is in several photos`() = runBlocking {
        val rome = album("Rome")
        val (a, b, c) = photos(3)
        val (d) = photos(1, rome)
        tag(a, "Nora", area)
        tag(b, "Nora", area)
        tag(c, "Luka")
        tag(d, "Ida", null, rome)
        val nora = find("Nora")
        assertEquals(400, failure { faces.correct(album, nora, listOf(a), NewName("nora")) }.status)
        val results = faces.correct(album, nora, listOf(a, c, d), NewName("Ida", PersonPlace(rome, find("Ida", rome))))
        assertEquals(listOf(null, Correction.UNTAGGED, Correction.GONE), results.map { it.reason })
        assertEquals(listOf("Ida" to area), shown(faces.tags(album, a)))
        assertEquals(2, faces.person(album, find("Ida")).connected?.people?.size)
        faces.correct(album, nora, listOf(b), null)
        assertEquals(emptyList<FaceTag>(), faces.tags(album, b))
        assertEquals(404, failure { faces.person(album, nora) }.status)
    }

    private suspend fun album(title: String) = demo.createAlbum(AlbumInput(title, "", "", "")).id

    private suspend fun photos(count: Int, album: String = this.album) =
        List(count) { demo.addPhoto(album, "batch", it, UploadFile("$it.jpg", byteArrayOf(it.toByte()))) {}.id }

    private suspend fun tag(photo: String, name: String, area: FaceArea? = null, album: String = this.album) =
        faces.addTag(album, photo, name, area, "request ${++requests}").tags

    private suspend fun people() = faces.people(album).map { it.name to it.photoCount }

    private suspend fun find(name: String, album: String = this.album) = faces.people(album).first { it.name == name }.id

    private fun shown(tags: List<FaceTag>) = tags.map { it.person.name to it.area }

    private fun failure(call: suspend () -> Unit): Problem.Failed =
        assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem as Problem.Failed
}
