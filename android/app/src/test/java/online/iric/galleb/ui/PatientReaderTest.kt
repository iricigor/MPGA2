package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okio.Buffer
import okio.BufferedSource
import online.iric.galleb.gallery.DetailsState
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.PhotoVariant
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PatientReaderTest {
    private val known = mutableSetOf<PhotoImage>()
    private val read = mutableListOf<PhotoImage>()
    private val plain = object : PhotoReader {
        override suspend fun read(image: PhotoImage): BufferedSource = Buffer().also { read += image }
        override fun knows(image: PhotoImage) = image in known
    }

    private fun incomplete(id: String) = Photo(id, "", details = DetailsState.Missing)
    private fun image(id: String, variant: PhotoVariant = PhotoVariant.Thumbnail) = incomplete(id).image("a", variant)

    @Test
    fun `only thumbnails without a link wait for the details of their photo`() = runTest {
        val arrival = CompletableDeferred<Unit>()
        val asked = mutableListOf<List<String>>()
        val photos = mutableMapOf("p1" to incomplete("p1"), "p2" to incomplete("p2"))
        val page = NearbyDetails(backgroundScope, photos::get) { photoIds ->
            asked += photoIds
            arrival.await()
            photoIds.forEach { photos[it] = photos.getValue(it).copy(details = DetailsState.Complete) }
        }
        val reader = PatientReader(plain, StandardTestDispatcher(testScheduler))
        reader.add(page)
        known += image("p2")

        for (image in listOf(image("p1"), image("p1", PhotoVariant.Preview), image("p2"), image("elsewhere"))) launch { reader.read(image) }
        runCurrent()
        assertEquals(setOf(image("p1", PhotoVariant.Preview), image("p2"), image("elsewhere")), read.toSet())
        assertEquals(listOf(listOf("p1")), asked)
        arrival.complete(Unit)
        runCurrent()
        assertEquals(image("p1"), read.last())
        assertEquals(4, read.size)
    }

    @Test
    fun `nothing waits for a page that is closed`() = runTest {
        val reader = PatientReader(plain, StandardTestDispatcher(testScheduler))
        val page = NearbyDetails(backgroundScope, ::incomplete) { CompletableDeferred<Unit>().await() }
        reader.add(page)
        launch { reader.read(image("p1")) }
        runCurrent()
        assertEquals(0, read.size)
        reader.remove(page)
        launch { reader.read(image("p2")) }
        runCurrent()
        assertEquals(setOf(image("p1"), image("p2")), read.toSet())
    }
}
