package online.iric.galleb.ui

import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.Role
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccessControllerTest {
    private val one = NamedAlbum("1", "One")
    private val two = NamedAlbum("2", "Two")
    private val self = listOf(Member("self", "Ada", "ada@example.com", Role.Admin, isSelf = true, etag = ""))

    @Test
    fun `a retry asks only for the albums that failed`() = runTest {
        val asked = mutableListOf<String>()
        var isBusy = true
        val access = AccessController(this) { id ->
            asked += id
            if (id == "2" && isBusy) throw GalleryException(Problem.Failed(503, null))
            self
        }
        access.load(listOf(one, two)).join()
        assertEquals(listOf(two), access.state.value.data?.failed?.map { it.album })
        isBusy = false
        access.retry()?.join()
        assertEquals(listOf("1", "2", "2"), asked)
        assertEquals(listOf(one, two), access.state.value.data?.albums?.map { it.album })
        assertEquals(emptyList<Any>(), access.state.value.data?.failed)
    }

    @Test
    fun `the people of other albums are gone at once`() = runTest {
        val access = AccessController(this) { self }
        access.load(listOf(one, two)).join()
        val request = access.load(listOf(one))
        assertNull(access.state.value.data)
        assertEquals(1, access.state.value.waiting)
        request.join()
        assertEquals(listOf(one), access.state.value.data?.albums?.map { it.album })
    }
}
