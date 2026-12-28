package online.iric.galleb.recognition

import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RecognitionFilesTest {
    @get:Rule
    val folder = TemporaryFolder()
    private val server = MockWebServer()
    private val contents = listOf(ByteArray(100_000) { it.toByte() }, ByteArray(300) { 7 })
    private val models = contents.mapIndexed { index, bytes ->
        RecognitionFile("$index.onnx", bytes.size, MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) })
    }
    private val files by lazy {
        RecognitionFiles(folder.root.resolve("models"), origin = server.url("").toString().trimEnd('/'), files = models)
    }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    private fun reply(body: ByteArray, status: Int = 200) =
        server.enqueue(MockResponse.Builder().code(status).body(Buffer().write(body)).build())

    private fun problem() = assertThrows(ScanException::class.java) { runBlocking { files.load {} } }.problem

    @Test
    fun `downloads each model once and checks it every time`() = runBlocking {
        assertEquals(100_300, files.missingBytes())
        contents.forEach { reply(it) }
        val progress = mutableListOf<Long>()
        val loaded = files.load(progress::add)
        assertEquals(models.map { it.name }, loaded.map { it.name })
        loaded.zip(contents) { file, bytes -> assertArrayEquals(bytes, file.readBytes()) }
        assertEquals(progress.sorted(), progress)
        assertEquals(100_300L, progress.last())
        assertEquals(listOf("/recognition/0.onnx", "/recognition/1.onnx"), List(2) { server.takeRequest().url.encodedPath })
        assertEquals(0, files.missingBytes())

        loaded[0].resolveSibling("older.onnx").writeText("Not needed any more")
        assertEquals(loaded, files.load {})
        assertEquals(2, server.requestCount)
        assertEquals(models.map { it.name }, loaded[0].parentFile?.list()?.sorted())

        // The size alone does not prove that a file is intact.
        loaded[1].writeBytes(ByteArray(300) { 8 })
        reply(contents[1])
        assertArrayEquals(contents[1], files.load {}[1].readBytes())
        assertEquals(3, server.requestCount)
    }

    @Test
    fun `never keeps a file that is not the expected one`() {
        reply(ByteArray(100_000))
        assertEquals(ScanProblem.FilesUnexpected, problem())
        reply(ByteArray(100_001) { it.toByte() })
        assertEquals(ScanProblem.FilesUnexpected, problem())
        reply("Not found".toByteArray(), 404)
        assertEquals(ScanProblem.FilesUnavailable, problem())
        server.close()
        assertEquals(ScanProblem.Offline, problem())
        assertEquals(emptyList<String>(), folder.root.resolve("models").list()?.toList())
    }
}
