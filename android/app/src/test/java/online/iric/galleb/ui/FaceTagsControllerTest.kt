package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.FaceArea
import online.iric.galleb.gallery.FaceTag
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.HumanPerson
import online.iric.galleb.gallery.NewName
import online.iric.galleb.gallery.Offer
import online.iric.galleb.gallery.PHOTO_EDITED
import online.iric.galleb.gallery.Person
import online.iric.galleb.gallery.PersonName
import online.iric.galleb.gallery.PersonPlace
import online.iric.galleb.gallery.PhotoFaces
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.TagChange
import online.iric.galleb.recognition.FaceKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class FaceTagsControllerTest {
    private val area = FaceArea(0.1, 0.1, 0.2, 0.2)
    private val api = FakeFaces()
    private val larger = FaceArea(0.4, 0.4, 0.3, 0.3)
    private var changes = 0
    private var edits = 0

    private val seen = mutableListOf<List<String>>()

    private fun CoroutineScope.controller() =
        FaceTagsController(this, api, "album", onTags = { _, _, tags -> seen += tags.map { it.person.name } }) { changes++ }

    @Test
    fun `adds, changes and removes a tag`() = runTest {
        val faces = controller()
        faces.show("p1", canTag = true)
        faces.start()
        assertFalse(faces.isTagging)
        advanceUntilIdle()
        assertEquals(emptyList<FaceTag>(), faces.tags)

        faces.start()
        advanceUntilIdle()
        assertEquals(listOf("Nora", "Luka"), faces.suggestions)
        faces.save()
        assertEquals(FaceRefusal.NoName, faces.refusal)
        faces.place(area)
        faces.rename("  nora ")
        assertNull(faces.refusal)
        assertEquals(listOf("Nora"), faces.suggestions)
        faces.save()
        assertTrue(faces.isSaving)
        // Whatever the user does meanwhile would get lost.
        faces.rename("Somebody else")
        faces.cancel()
        advanceUntilIdle()
        val nora = faces.tags!!.single()
        assertEquals("Nora" to area, nora.person.name to nora.area)
        assertEquals(FaceNotice.Kind.Added to "Nora", faces.notice?.kind to faces.notice?.name)
        assertEquals(FaceDraft(), faces.draft)
        assertEquals(listOf("Luka"), faces.suggestions)

        assertTrue(faces.select(nora))
        faces.save()
        assertEquals(FaceDraft(), faces.draft)
        assertEquals(1, changes)

        faces.select(nora)
        faces.place(area.copy(x = 0.3))
        faces.save()
        advanceUntilIdle()
        // The name stayed the same.
        assertEquals(listOf(null to area.copy(x = 0.3)), api.edits)
        faces.select(faces.tags!!.single())
        faces.remove()
        advanceUntilIdle()
        assertEquals(emptyList<FaceTag>(), faces.tags)
        assertEquals(FaceNotice.Kind.Removed, faces.notice?.kind)
        assertEquals(3, changes)
    }

    @Test
    fun `sends a tag again without adding it twice`() = runTest {
        val faces = controller()
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        faces.rename("Ida")
        faces.place(area)
        api.losesAnswer = true
        faces.save()
        advanceUntilIdle()
        assertEquals(FaceRefusal.Failed(Problem.Offline), faces.refusal)
        assertEquals("Ida", faces.draft?.name)

        faces.save()
        advanceUntilIdle()
        assertEquals(1, faces.tags?.size)
        faces.rename("Ida")
        faces.place(area.copy(x = 0.5))
        faces.save()
        advanceUntilIdle()
        assertEquals(2, faces.tags?.size)
        val (first, again, other) = api.requests
        assertEquals(first, again)
        assertNotEquals(first, other)
    }

    @Test
    fun `nothing that is not saved gets lost`() = runTest {
        val faces = controller()
        api.tags["p1"] = listOf(FaceTag("t1", api.people[0], area), FaceTag("t2", api.people[1]))
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        faces.rename("Ida")
        assertFalse(faces.select(faces.tags!!.first()))
        assertEquals(FaceRefusal.Unsaved, faces.refusal)
        faces.stop()
        assertTrue(faces.isTagging)

        // Back leaves the draft first, then the tag, then the editor.
        faces.back()
        assertEquals(FaceDraft(), faces.draft)
        assertTrue(faces.select(faces.tags!!.first()))
        faces.back()
        assertEquals(FaceDraft(), faces.draft)
        faces.back()
        assertFalse(faces.isTagging)
        assertTrue(api.requests.isEmpty() && api.edits.isEmpty())
    }

    @Test
    fun `tagging continues with the next photo when that is allowed`() = runTest {
        val faces = controller()
        api.tags["p2"] = listOf(FaceTag("t1", api.people[0], area))
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        faces.show("p2", canTag = true)
        assertNull(faces.tags)
        assertTrue(faces.isTagging)
        advanceUntilIdle()
        assertEquals("t1", faces.tags?.single()?.id)
        faces.show("p3", canTag = false)
        assertFalse(faces.isTagging)
        advanceUntilIdle()
        faces.start()
        assertFalse(faces.isTagging)
    }

    @Test
    fun `a late answer does not end up on another photo`() = runTest {
        val faces = controller()
        api.tags["p2"] = listOf(FaceTag("t1", api.people[0], area))
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        faces.rename("Luka")
        val answer = CompletableDeferred<Unit>()
        api.answer = answer
        faces.save()
        testScheduler.runCurrent()
        faces.show("p2", canTag = true)
        answer.complete(Unit)
        advanceUntilIdle()
        assertEquals("t1", faces.tags?.single()?.id)
        assertNull(faces.notice)
        assertEquals(1, changes)
    }

    @Test
    fun `shows what others did after a conflict`() = runTest {
        val faces = controller()
        api.tags["p1"] = listOf(FaceTag("t1", api.people[0], area))
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        faces.select(faces.tags!!.single())
        faces.rename("Ida")
        // Somebody else removed it.
        api.tags["p1"] = emptyList()
        faces.save()
        advanceUntilIdle()
        assertEquals(emptyList<FaceTag>(), faces.tags)
        assertTrue(faces.refusal is FaceRefusal.Failed)
        // The next attempt adds the person.
        assertEquals(FaceDraft(null, "Ida", area), faces.draft)
        faces.save()
        advanceUntilIdle()
        assertEquals("Ida", faces.tags?.single()?.person?.name)
    }

    @Test
    fun `an edit by somebody else takes the box away, but not the name`() = runTest {
        val faces = FaceTagsController(this, api, "album", onEdited = { edits++ }) { changes++ }
        api.version = 1
        api.tags["p1"] = listOf(FaceTag("t1", api.people[0], area))
        faces.show("p1", canTag = true, editVersion = 1)
        advanceUntilIdle()
        faces.start()
        faces.place(larger)
        faces.rename("Ida")

        api.version = 2
        faces.save()
        advanceUntilIdle()
        assertEquals(1 to 0, edits to changes)
        assertEquals(FaceDraft(null, "Ida", larger), faces.draft)
        // The viewer has loaded the edited photo, on which Nora is elsewhere.
        api.tags["p1"] = listOf(FaceTag("t1", api.people[0], larger))
        faces.show("p1", canTag = true, editVersion = 2)
        assertNull(faces.tags)
        assertEquals(FaceDraft(null, "Ida", null), faces.draft)
        advanceUntilIdle()
        assertEquals(larger, faces.tags?.single()?.area)
        faces.place(area)
        faces.save()
        advanceUntilIdle()
        assertEquals(listOf("Nora", "Ida"), faces.tags?.map { it.person.name })
    }

    @Test
    fun `a face that recognition found becomes a tag with one tap`() = runTest {
        val faces = controller()
        val found = OpenFace(FaceKey("p1", "f"), area, editVersion = 0, person = api.people[0])
        assertFalse("The tags are not known yet", faces.select(found))
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        assertTrue(faces.select(found))
        assertEquals(FaceDraft(null, "Nora", area, found), faces.draft)
        // It is only a guess, so the user can leave without an answer.
        assertTrue(faces.release())
        faces.load()
        advanceUntilIdle()
        assertEquals(found, faces.draft?.found)
        faces.rename("Luka")
        assertFalse(faces.release())
        faces.save()
        advanceUntilIdle()
        assertEquals(listOf("Luka" to area), faces.tags?.map { it.person.name to it.area })
        assertEquals(listOf("Luka"), seen.last())

        // Somebody edits the photo, which moves the face.
        faces.select(found)
        faces.show("p1", canTag = true, editVersion = 1)
        assertEquals(FaceDraft(null, "Nora", null), faces.draft)
    }

    @Test
    fun `an offer from another album tags and connects at once`() = runTest {
        val igor = Offer("summer", "i2", "Igor", listOf("Summer"), null)
        api.offers = listOf(igor, Offer("winter", "i3", "Nora", listOf("Winter"), null))
        val faces = FaceTagsController(this, api, "album", connects = { true }) { changes++ }
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.start()
        advanceUntilIdle()
        assertEquals("Nobody is offered before the user types", emptyList<Offer>(), faces.suggestedOffers)
        faces.rename("ig")
        assertEquals(listOf(igor), faces.suggestedOffers)

        api.losesAnswer = true
        faces.choose(igor)
        advanceUntilIdle()
        assertEquals("Igor", faces.draft?.name)
        faces.choose(igor)
        advanceUntilIdle()
        assertEquals("The same request is sent again", 1, api.requests.distinct().size)
        faces.rename("Igor")
        faces.save()
        advanceUntilIdle()
        assertEquals("Without the connection it is another request", 2, api.requests.distinct().size)
        assertEquals(listOf(igor.place, igor.place, null), api.joins)

        // The name of a tag stays, but its person can be connected.
        api.edits.clear()
        val tag = faces.tags!!.first()
        faces.select(tag)
        assertEquals(emptyList<Offer>(), faces.suggestedOffers)
        faces.choose(igor)
        advanceUntilIdle()
        assertEquals(listOf<Pair<String?, FaceArea?>>("Igor" to null), api.edits)
        assertEquals(igor.place, api.joins.last())
    }

    @Test
    fun `a face that looks like somebody of another album connects them, unless the user types another name`() = runTest {
        val igor = HumanPerson("summer", "Summer", "i2", "Igor", 3)
        val face = OpenFace(FaceKey("p1", "f1"), area, 0, PersonName("i2", "Igor"), igor)
        val faces = FaceTagsController(this, api, "album", connects = { true }) { changes++ }
        faces.show("p1", canTag = true)
        advanceUntilIdle()
        faces.select(face)
        assertEquals("Igor" to igor, faces.draft?.name to faces.draft?.from)
        faces.rename("Ivan")
        assertNull(faces.draft?.from)
        faces.save()
        advanceUntilIdle()
        faces.select(face)
        faces.rename(" igor")
        faces.save()
        advanceUntilIdle()
        assertEquals(listOf(null, igor.place), api.joins)
    }

    @Test
    fun `offers fit the typed name`() {
        val offers = (1..6).map { Offer("a$it", "p$it", if (it == 6) "Nora" else "Igor", listOf("A$it"), null) }
        assertEquals(emptyList<Offer>(), suggestOffers(offers, " "))
        assertEquals(emptyList<Offer>(), suggestOffers(offers, "igor", current = "Igor"))
        assertEquals(offers.take(4), suggestOffers(offers, "igor"))
        assertEquals(listOf(offers[5]), suggestOffers(offers, "no", current = "Igor"))
    }

    private class FakeFaces : PhotoFaces {
        val people = mutableListOf(PersonName("n", "Nora"), PersonName("l", "Luka"))
        val tags = mutableMapOf<String, List<FaceTag>>()
        val requests = mutableListOf<String>()
        val edits = mutableListOf<Pair<String?, FaceArea?>>()
        var losesAnswer = false
        var offers = listOf<Offer>()
        val joins = mutableListOf<PersonPlace?>()

        /** How often the photo was edited. */
        var version: Int? = null
        var answer = CompletableDeferred(Unit)

        override suspend fun people(albumId: String) = people.map { Person(it.id, it.name, photoCount = 1) }

        override suspend fun tags(albumId: String, photoId: String) = tags[photoId].orEmpty()

        override suspend fun addTag(
            albumId: String, photoId: String, name: String, area: FaceArea?, requestId: String, editVersion: Int?, join: PersonPlace?,
        ): TagChange {
            requests += requestId
            joins += join
            requireVersion(editVersion)
            return change(photoId) { old -> if (old.any { it.id == requestId }) old else old + FaceTag(requestId, named(name), area) }
        }

        override suspend fun changeTag(
            albumId: String, photoId: String, tagId: String, name: String?, area: FaceArea?, editVersion: Int?, join: PersonPlace?,
        ): TagChange {
            joins += join
            requireVersion(editVersion)
            if (tags[photoId].orEmpty().none { it.id == tagId }) throw GalleryException(Problem.Failed(404, "This tag was removed."))
            edits += name to area
            return change(photoId) { old ->
                old.map { if (it.id != tagId) it else FaceTag(tagId, name?.let(::named) ?: it.person, area ?: it.area) }
            }
        }

        override suspend fun removeTag(albumId: String, photoId: String, tagId: String) =
            change(photoId) { old -> old.filter { it.id != tagId } }

        private fun requireVersion(seen: Int?) {
            if (seen != version) throw GalleryException(Problem.Failed(412, "Someone else edited this photo.", PHOTO_EDITED))
        }

        private fun named(name: String) = people.find { it.name.equals(name, ignoreCase = true) }
            ?: PersonName(name, name).also { people += it }

        private suspend fun change(photoId: String, change: (List<FaceTag>) -> List<FaceTag>): TagChange {
            val new = change(tags[photoId].orEmpty())
            tags[photoId] = new
            answer.await()
            if (losesAnswer) {
                losesAnswer = false
                throw GalleryException(Problem.Offline)
            }
            return TagChange(new, Album("album", "Album", null))
        }

        override suspend fun person(albumId: String, personId: String) = error("Not used")
        override suspend fun rename(albumId: String, personId: String, name: String) = error("Not used")
        override suspend fun merge(albumId: String, personId: String, into: String) = error("Not used")
        override suspend fun remove(albumId: String, personId: String) = error("Not used")
        override suspend fun offers(albumId: String, personId: String?) = offers
        override suspend fun join(albumId: String, personId: String, other: PersonPlace) = error("Not used")
        override suspend fun separate(albumId: String, personId: String) = error("Not used")
        override suspend fun everybody() = error("Not used")
        override suspend fun different(albumId: String, personId: String, other: PersonPlace) = error("Not used")
        override suspend fun correct(albumId: String, personId: String, photoIds: List<String>, to: NewName?) = error("Not used")
    }
}
