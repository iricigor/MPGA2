package online.iric.galleb.ui

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import okio.Buffer
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoReader
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.ZipTarget
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PhotoSaverTest {
    private val image = PhotoImage("a", "p", PhotoVariant.Preview, version = "1")
    private var read: suspend (PhotoImage) -> Buffer = { Buffer().writeUtf8(it.variant.path) }

    private fun TestScope.saver() = PhotoSaver(this, PhotoReader { read(it) }, StandardTestDispatcher(testScheduler))

    @Test
    fun `saves the version of the photo that was asked for`() = runTest {
        val saver = saver()
        val target = Target()
        saver.start(image, target)
        assertTrue(saver.state.value!!.isRunning)
        advanceUntilIdle()
        assertEquals(PhotoSaving(image, savedAs = "photo.webp"), saver.state.value)
        assertArrayEquals("preview".toByteArray(), target.bytes.toByteArray())
        assertEquals(listOf("keep"), target.calls)
    }

    @Test
    fun `leaves no part of a file behind`() = runTest {
        val saver = saver()
        for ((failure, expected) in listOf(
            IOException("Timeout") to Problem.Offline,
            GalleryException(Problem.Failed(404, "Gone.")) to Problem.Failed(404, "Gone."),
        )) {
            read = { throw failure }
            val target = Target()
            saver.start(image, target)
            advanceUntilIdle()
            assertEquals(PhotoSaving(image, problem = expected), saver.state.value)
            assertEquals(listOf("delete"), target.calls)
        }
        read = { Buffer() }
        val full = Target(isFull = true)
        saver.start(image, full)
        advanceUntilIdle()
        assertEquals(PhotoSaving(image, isUnwritten = true), saver.state.value)
        assertEquals(listOf("delete"), full.calls)
    }

    @Test
    fun `an earlier file does not hide what the latest one does`() = runTest {
        val saver = saver()
        val slow = CompletableDeferred<Unit>()
        read = { if (it.photoId == "slow") slow.await(); Buffer() }
        val first = Target()
        saver.start(image.copy(photoId = "slow"), first)
        testScheduler.runCurrent()
        saver.start(image, Target())
        testScheduler.runCurrent()
        slow.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("keep"), first.calls)
        assertEquals(PhotoSaving(image, savedAs = "photo.webp"), saver.state.value)
    }

    private class Target(private val isFull: Boolean = false) : ZipTarget {
        val bytes = ByteArrayOutputStream()
        val calls = mutableListOf<String>()

        override fun name() = "photo.webp"
        override fun open(): OutputStream = if (isFull) throw IOException("No room") else bytes
        override fun keep() { calls += "keep" }
        override fun delete() { calls += "delete" }
    }
}
