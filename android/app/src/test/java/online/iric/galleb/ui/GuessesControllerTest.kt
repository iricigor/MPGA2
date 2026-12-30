package online.iric.galleb.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryException
import online.iric.galleb.gallery.GuessStep
import online.iric.galleb.gallery.MatchStrength
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoGuesses
import online.iric.galleb.gallery.PhotoSearchProgress
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.UNCLEAR_SEARCH
import online.iric.galleb.recognition.SwitchResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class GuessesControllerTest {
    private val asked = mutableListOf<Pair<String, String?>>()
    private val albums = mutableListOf<String>()
    private var problem: Problem? = null
    private var gate: CompletableDeferred<Unit>? = null

    /** The photos of every step, in the order of the answer. */
    private var steps = listOf(listOf("z", "b"), listOf("b", "a"), listOf("m"))
    private var waiting = 0

    /** Photos without a match are of an older gallery service. */
    private var matches = emptyMap<String, MatchStrength>()
    private val api = object : PhotoGuesses {
        override suspend fun find(text: String, albumId: String, cursor: String?): GuessStep {
            asked += text to cursor
            albums += albumId
            gate?.await()
            problem?.let { throw GalleryException(it) }
            val step = cursor?.toInt() ?: 0
            val photos = steps[step].map { Favorite(Photo("$text-$it", "p.jpg"), "a", "Alps", matches[it]) }
            return GuessStep(photos, waiting, "${step + 1}".takeIf { step < steps.lastIndex }, null, matches[steps.getOrNull(step + 1)?.first()])
        }

        override suspend fun switch(albumId: String, isOn: Boolean): SwitchResult = error("Not used")

        override suspend fun progress(albumId: String): PhotoSearchProgress = error("Not used")
    }

    private val GuessesController.found get() = state.value.photos.map { it.photo.id }

    @Test
    fun `shows the best guesses first, and more of them on request`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("se")
        advanceTimeBy(50)
        guesses.follow("sea")
        advanceUntilIdle()
        assertEquals(listOf("sea" to null), asked)
        assertEquals(listOf("sea-z", "sea-b"), guesses.found)
        assertFalse(guesses.state.value.isComplete)

        guesses.more()
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-z", "sea-b", "sea-a"), guesses.found)
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-z", "sea-b", "sea-a", "sea-m"), guesses.found)
        assertTrue(guesses.state.value.isComplete)
        assertEquals(listOf(null, "1", "2"), asked.map { it.second })
    }

    @Test
    fun `shows weak matches only on request, and hides them again for another text`() = runTest {
        steps = listOf(listOf("a", "b"), listOf("c", "d"), listOf("e"))
        matches = mapOf("a" to MatchStrength.Strong, "b" to MatchStrength.Possible, "c" to MatchStrength.Possible, "d" to MatchStrength.Weak, "e" to MatchStrength.Weak)
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        assertFalse(guesses.state.value.hasOnlyWeakLeft)
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-a", "sea-b", "sea-c"), guesses.found)
        assertTrue(guesses.state.value.hasOnlyWeakLeft)

        guesses.more()
        assertEquals(listOf("sea-a", "sea-b", "sea-c", "sea-d"), guesses.found)
        advanceUntilIdle()
        assertEquals(2, asked.size)
        assertTrue(guesses.state.value.hasMore)
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-a", "sea-b", "sea-c", "sea-d", "sea-e"), guesses.found)
        assertFalse(guesses.state.value.hasMore)
        guesses.refresh()
        advanceUntilIdle()
        assertEquals(5, guesses.found.size)

        guesses.follow("lake")
        assertEquals(5, guesses.found.size)
        advanceUntilIdle()
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("lake-a", "lake-b", "lake-c"), guesses.found)
    }

    @Test
    fun `offers the weak matches when there are no others`() = runTest {
        steps = listOf(listOf("a"), listOf("b"))
        matches = mapOf("a" to MatchStrength.Weak, "b" to MatchStrength.Weak)
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), guesses.found)
        assertTrue(guesses.state.value.run { isShown && hasMore && hasOnlyWeakLeft })
        guesses.more()
        assertEquals(listOf("sea-a"), guesses.found)
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-a", "sea-b"), guesses.found)
        assertFalse(guesses.state.value.hasMore)
    }

    @Test
    fun `asks for weak matches that are not here yet with the first press`() = runTest {
        steps = listOf(listOf("a"), listOf("b"))
        matches = mapOf("a" to MatchStrength.Possible, "b" to MatchStrength.Weak)
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-a", "sea-b"), guesses.found)
    }

    @Test
    fun `asks nothing without a text`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("")
        guesses.refresh()
        advanceUntilIdle()
        assertFalse(guesses.state.value.isShown)
        guesses.follow("sea")
        advanceUntilIdle()
        guesses.follow("")
        assertEquals(GuessesState(), guesses.state.value)
        assertEquals(1, asked.size)
    }

    @Test
    fun `is shown without photos only while there is something to tell`() = runTest {
        steps = listOf(emptyList())
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        assertTrue(guesses.state.value.isShown)
        advanceUntilIdle()
        assertFalse(guesses.state.value.isShown)
        waiting = 2
        guesses.refresh()
        advanceUntilIdle()
        assertTrue(guesses.state.value.isShown)
    }

    @Test
    fun `keeps the guesses of the text before until the first answer, and ignores what comes too late`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        gate = CompletableDeferred()
        guesses.more()
        advanceTimeBy(1)
        guesses.follow("lake")
        advanceTimeBy(200)
        assertEquals(listOf("sea-z", "sea-b"), guesses.found)
        assertFalse(guesses.state.value.isCurrent)
        gate!!.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("lake-z", "lake-b"), guesses.found)
        assertTrue(guesses.state.value.isCurrent)
    }

    @Test
    fun `starts over for another album, and stays in it`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        guesses.follow("sea", "a")
        assertFalse(guesses.state.value.isCurrent)
        advanceUntilIdle()
        guesses.more()
        advanceUntilIdle()
        guesses.follow("sea", "a")
        guesses.refresh()
        advanceUntilIdle()
        assertEquals(listOf("", "a", "a", "a", "a"), albums)
        assertEquals(listOf(null, null, "1", null, "1"), asked.map { it.second })
    }

    @Test
    fun `goes on where a problem stopped it, or starts over when nothing was found`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        problem = Problem.Offline
        guesses.more()
        advanceUntilIdle()
        assertEquals(listOf("sea-z", "sea-b"), guesses.found)
        assertEquals(Problem.Offline, guesses.state.value.problem)
        problem = null
        guesses.retry()
        advanceUntilIdle()
        assertEquals(listOf("sea-z", "sea-b", "sea-a"), guesses.found)
        assertNull(guesses.state.value.problem)

        problem = Problem.Offline
        guesses.follow("lake")
        advanceUntilIdle()
        assertEquals(emptyList<String>(), guesses.found)
        assertTrue(guesses.state.value.isShown)
        problem = null
        guesses.retry()
        advanceUntilIdle()
        assertEquals(listOf("lake-z", "lake-b"), guesses.found)
        assertEquals(listOf(null, "1", "1", null, null), asked.map { it.second })
    }

    @Test
    fun `has a hint only for a text that cannot be searched for`() = runTest {
        val guesses = GuessesController(this, api)
        problem = Problem.Failed(400, "A word is missing.", UNCLEAR_SEARCH)
        guesses.follow("dog AND")
        advanceUntilIdle()
        assertEquals("A word is missing.", guesses.state.value.hint)
        problem = Problem.Failed(503, "Please retry.")
        guesses.retry()
        advanceUntilIdle()
        assertNull(guesses.state.value.hint)
    }

    @Test
    fun `guesses as many again after a visit to an album, and keeps a star`() = runTest {
        val guesses = GuessesController(this, api)
        guesses.follow("sea")
        advanceUntilIdle()
        guesses.more()
        advanceUntilIdle()
        guesses.showFavorite("sea-b", true)
        assertEquals(listOf("sea-b"), guesses.state.value.photos.filter { it.photo.isFavorite == true }.map { it.photo.id })
        guesses.follow("sea")
        advanceUntilIdle()
        assertEquals(2, asked.size)

        steps = listOf(listOf("b"), listOf("c"), listOf("d"), listOf("e"))
        guesses.expectChanges()
        guesses.follow("sea")
        advanceUntilIdle()
        assertEquals(listOf("sea-b", "sea-c", "sea-d"), guesses.found)
        assertFalse(guesses.state.value.isComplete)
        assertEquals(listOf(null, "1", null, "1", "2"), asked.map { it.second })
    }
}
