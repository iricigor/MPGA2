package online.iric.galleb.gallery

import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Headers.Companion.headersOf
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

private const val EDIT_BODY =
    """{"turns":1,"angle":0,"crop":{"x":0.0,"y":0.0,"width":1.0,"height":1.0},"brightness":0,"contrast":0,"saturation":0}"""

class GalleryApiTest {
    private val server = MockWebServer()
    private var token: (fresh: Boolean) -> String? = { fresh -> if (fresh) "fresh" else "cached" }
    private val api by lazy { GalleryApi(server.url("/"), galleryHttpClient()) { token(it) } }

    @Before
    fun startServer() = server.start()

    @After
    fun stopServer() = server.close()

    @Test
    fun `reads all pages as the signed-in user`() = runBlocking {
        reply("""{"items":[{"id":"a","title":"Alps","role":null}],"cursor":"next/1","canCreate":false}""")
        reply("""{"items":[],"cursor":"next/2","canCreate":false}""")
        reply("""{"items":[{"id":"a","title":"Alps","role":null},{"id":"b","title":"Baltic","role":null}],"cursor":null}""")

        assertEquals(listOf(Album("a", "Alps", null), Album("b", "Baltic", null)), api.albums())

        val requests = List(3) { server.takeRequest() }
        assertEquals(listOf(null, "next/1", "next/2"), requests.map { it.url.queryParameter("cursor") })
        requests.forEach {
            assertEquals("/api/albums", it.url.encodedPath)
            assertEquals("50", it.url.queryParameter("limit"))
            assertEquals("Bearer cached", it.headers["Authorization"])
        }
    }

    @Test
    fun `reads what a member may know about an album`() = runBlocking {
        fun album(date: String, cover: String) =
            """{"id":"a","title":"Alps","role":"Contributor","description":"Hiking","location":"Chamonix",
                "date":"$date","photoCount":3,"coverPhotoId":$cover,"etag":"1","binDays":30,"alias":"k7m4"}"""
        reply(album(date = "2026-07-14", cover = "\"p\""))
        reply(album(date = "", cover = "null"))

        val details = AlbumDetails(Role.Contributor, "Hiking", "Chamonix", LocalDate.of(2026, 7, 14), 3, "p", "1", binDays = 30)
        assertEquals(Album("a", "Alps", details, "k7m4"), api.album("a"))
        assertEquals(Album("a", "Alps", details.copy(date = null, coverPhotoId = null), "k7m4"), api.album("a"))
    }

    @Test
    fun `resolves a short link with the signed-in session`() = runBlocking {
        reply("""{"id":"album-id"}""")
        assertEquals("album-id", api.resolveAlbumAlias("k7m4"))
        val request = server.takeRequest()
        assertEquals("/api/a/k7m4", request.url.encodedPath)
        assertEquals("Bearer cached", request.headers["Authorization"])
    }

    @Test
    fun `reads every date and the uploader of a photo`() = runBlocking {
        reply(
            """{"items":[{"id":"p","name":"p.jpg","canDelete":true,"contentType":"image/jpeg","date":"1987-07",
                "fileDate":"2025-02-03T00:00:00.000Z","uploadedAt":"2026-09-01T00:00:00.000Z","width":4032,"height":3024,"digest":"abc",
                "properties":[["Camera","X"],["Date taken","2025-01-02 03:04"]],
                "uploader":{"id":"u1","name":"Ana","imageUrl":"https://img.example.com/ana","isSelf":true}},
                {"id":"q","name":"q.jpg","uploader":null},{"id":"r","name":"r.jpg"}],"cursor":null}""",
        )
        val photo = Photo(
            "p", "p.jpg", true, "image/jpeg", "1987-07", "2025-01-02 03:04", "2025-02-03T00:00:00.000Z",
            "2026-09-01T00:00:00.000Z", 4032, 3024, Uploader("u1", "Ana", "https://img.example.com/ana", isSelf = true), "abc",
        )
        assertEquals(listOf(photo, Photo("q", "q.jpg"), Photo("r", "r.jpg")), api.photos("a"))
    }

    @Test
    fun `reads the short list of an album, and the details of some of its photos`() = runBlocking {
        val album = """"id":"a","title":"Alps","role":"Reader","description":"","location":"","date":"","photoCount":2"""
        reply("""{$album,"photoList":50}""")
        reply("""{$album}""")
        assertEquals(listOf(50, 0), List(2) { api.album("a").details!!.photoList })
        repeat(2) { server.takeRequest() }

        reply(
            """{"items":[{"id":"p","date":"1987-07","captured":"2026-07-01 18:30","fileDate":"2026-07-02T00:00:00.000Z",
                "uploadedAt":"2026-09-01T00:00:00.000Z","width":400,"height":300,"shownWidth":300,"shownHeight":200,"editVersion":2,
                "location":[45.5,13.25],"tags":["Sea"]}],"cursor":"next"}""",
        )
        reply("""{"items":[{"id":"q"}],"cursor":null}""")
        val listed = Photo(
            "p", "", date = "1987-07", captured = "2026-07-01 18:30", fileDate = "2026-07-02T00:00:00.000Z",
            uploadedAt = "2026-09-01T00:00:00.000Z", width = 400, height = 300, location = Coordinates(45.5, 13.25), editVersion = 2,
            shownWidth = 300, shownHeight = 200, details = DetailsState.Missing, listedTags = listOf("Sea"),
        )
        assertEquals(listOf(listed, Photo("q", "", editVersion = 0, details = DetailsState.Missing)), api.photoList("a"))
        val pages = List(2) { server.takeRequest() }
        assertEquals(listOf("GET /api/albums/a/photo-list"), pages.map { "${it.method} ${it.url.encodedPath}" }.distinct())
        assertEquals(listOf(null, "next"), pages.map { it.url.queryParameter("cursor") })

        val link = """{"url":"https://galleb.blob.core.windows.net/photos/q?sig=1","expiresOn":"2026-07-14T10:05:00.000Z"}"""
        reply("""{"items":[{"id":"q","name":"q.jpg","thumbnail":$link},{"id":"p","name":"p.jpg"}]}""", status = 201)
        val (q, p) = api.detailedPhotos("a", listOf("q", "gone", "p"))
        assertEquals(listOf(Photo("q", "q.jpg"), Photo("p", "p.jpg")), listOf(q.photo, p.photo))
        assertEquals("/photos/q", q.thumbnail!!.url.encodedPath)
        assertNull("Its link has to be asked for", p.thumbnail)
        val request = server.takeRequest()
        assertEquals("POST /api/albums/a/photo-list", "${request.method} ${request.url.encodedPath}")
        assertEquals("""{"photoIds":["q","gone","p"]}""", request.body!!.utf8())
    }

    @Test
    fun `arranges the photos of the short list like those with all details`() = runBlocking {
        val detailed = """{"items":[{"id":"evening","name":"1.jpg","properties":[["Date taken","2026-07-01 18:30"]]},
            {"id":"twin","name":"2.jpg","properties":[["Date taken","2026-07-01 18:30"]]},
            {"id":"morning","name":"3.jpg","properties":[["Date taken","2026-07-01 08:05"]]},
            {"id":"file","name":"4.jpg","fileDate":"2026-07-01T12:00:00.000Z","uploadedAt":"2026-07-20T12:00:00.000Z"},
            {"id":"assigned","name":"5.jpg","date":"2026-07-01","properties":[["Date taken","1999-01-01 10:00"]]},
            {"id":"month","name":"6.jpg","date":"2026-07"},{"id":"year","name":"7.jpg","date":"1987"},
            {"id":"uploaded","name":"8.jpg","uploadedAt":"2026-06-30T12:00:00.000Z"},{"id":"created","name":"9.jpg"}]}"""
        reply(detailed)
        reply(
            detailed.replace(Regex(""""name":"\d\.jpg",?"""), "")
                .replace(Regex(""""properties":\[\["Date taken",("[^"]+")]]"""), "\"captured\":$1").replace(",}", "}"),
        )
        val album = AlbumDetails(Role.Reader, "", "", null, 9, null, createdAt = "2026-08-01T10:00:00Z")
        // The website arranges the same photos like this: byPeriod and photoDate in src/photo-dates.ts.
        val expected = listOf(
            "1987" to "year", "2026-06" to "uploaded", "2026-07" to "month file assigned morning evening twin", "2026-08" to "created",
        )
        for (photos in listOf(api.photos("a"), api.photoList("a"))) {
            val periods = byPeriod(photos) { photoDate(it, album, ZoneOffset.UTC)?.value }
            assertEquals(expected, periods.map { (key, items) -> key to items.joinToString(" ") { it.id } })
        }
    }

    @Test
    fun `reads all photos when an older gallery service answers instead of the one with the short list`() = runBlocking {
        reply("", status = 404)
        reply("""{"items":[{"id":"p","name":"p.jpg"}],"cursor":null}""")
        assertEquals(listOf(Photo("p", "p.jpg")), api.photoList("a"))
        reply("""{"error":"Album not found."}""", status = 404)
        assertEquals(Problem.Failed(404, "Album not found."), problem { api.photoList("a") })
    }

    @Test
    fun `reads captions, tags and favorites where the gallery service has them`() = runBlocking {
        reply(
            """{"items":[{"id":"p","name":"p.jpg","caption":"Sunset","tags":["Sea"],"descriptionVersion":2,"canDescribe":true,
                "favorite":true},{"id":"q","name":"q.jpg","caption":"","tags":[],"favorite":false}],"cursor":null}""",
        )
        assertEquals(
            listOf(
                Photo("p", "p.jpg", description = Description("Sunset", listOf("Sea"), 2, canEdit = true), isFavorite = true),
                Photo("q", "q.jpg", description = Description(), isFavorite = false),
            ),
            api.photos("a"),
        )
        reply("""{"items":[],"cursor":null,"favorites":true,"search":true}""")
        assertEquals(AlbumListing(emptyList(), false, false, hasFavorites = true, hasSearch = true), api.albumListing())
        reply("""{"items":[],"cursor":null}""")
        assertEquals(AlbumListing(emptyList(), false, false), api.albumListing())
    }

    @Test
    fun `saves a caption with the version that the user has seen`() = runBlocking {
        val photo = """{"id":"p","name":"p.jpg","caption":"Dawn","tags":["Sea"],"descriptionVersion":3,"canDescribe":true}"""
        reply("""{"photo":$photo,"album":{"id":"a","title":"Alps","role":null}}""")
        val latest = Description("Dawn", listOf("Sea"), 3, canEdit = true)
        assertEquals(latest, api.describePhoto("a", "p", Description("Dawn", listOf("Sea"), 2)).description)
        val request = server.takeRequest()
        assertEquals("PUT /api/albums/a/photos/p/description", "${request.method} ${request.url.encodedPath}")
        assertEquals("""{"caption":"Dawn","tags":["Sea"],"version":2}""", request.body!!.utf8())

        reply("""{"error":"Someone else changed it.","code":"description_changed"}""", 412)
        reply(photo)
        assertEquals(Problem.DescriptionChanged(latest), problem { api.describePhoto("a", "p", Description("Dusk", version = 2)) })
        reply("""{"error":"The album is busy."}""", 412)
        assertEquals(Problem.Failed(412, "The album is busy."), problem { api.describePhoto("a", "p", Description("Dusk")) })
    }

    @Test
    fun `reads an edit, also one with steps from a newer gallery service`() = runBlocking {
        val steps = """"turns":1,"angle":-3,"crop":{"x":0,"y":0,"width":0.5,"height":1},"brightness":5,"contrast":0,"saturation":0"""
        reply(
            """{"items":[{"id":"p","name":"p.jpg","edit":{$steps},"editVersion":4,"shownWidth":600,"shownHeight":900},
                {"id":"q","name":"q.jpg","edit":{$steps,"filter":"sepia"},"editVersion":1},
                {"id":"r","name":"r.jpg","edit":{"filter":"sepia"},"editVersion":1},
                {"id":"s","name":"s.jpg","edit":null,"editVersion":0},{"id":"t","name":"t.jpg"}],"cursor":null}""",
        )
        val edit = PhotoEdit(1, -3, FaceArea(0.0, 0.0, 0.5, 1.0), 5, 0, 0)
        val photos = api.photos("a")
        assertEquals(listOf(edit, edit, NO_EDIT, null, null), photos.map(Photo::edit))
        assertEquals(listOf(4, 1, 1, 0, null), photos.map(Photo::editVersion))
        assertEquals(600 to 900, photos[0].shownWidth to photos[0].shownHeight)
        // Only what an edit changes gets a new place in the caches.
        assertEquals(listOf("4", "4", "", ""), PhotoVariant.entries.map { photos[0].image("a", it).version })
        assertEquals(listOf("", ""), photos.takeLast(2).map { it.image("a", PhotoVariant.Preview).version })

        val album = """"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":1,"coverPhotoId":"p""""
        reply("""{$album,"editPhotos":true,"coverVersion":7}""")
        reply("""{$album}""")
        val details = List(2) { api.album("a").details!! }
        assertEquals(listOf(true, false), details.map(AlbumDetails::editPhotos))
        assertEquals(listOf("cover-7", ""), details.map { it.coverImage("a")!!.version })
    }

    @Test
    fun `saves an edit with the version that the user has seen`() = runBlocking {
        val edit = NO_EDIT.copy(turns = 1)
        val photo = """{"id":"p","name":"p.jpg","edit":${EDIT_BODY},"editVersion":3}"""
        repeat(2) { reply("""{"photo":$photo,"album":{"id":"a","title":"Alps","role":null}}""") }
        assertEquals(edit to 3, api.editPhoto("a", "p", edit, 2).run { this.edit to editVersion })
        api.editPhoto("a", "p", null, 3)
        val requests = List(2) { server.takeRequest() }
        assertEquals("PUT /api/albums/a/photos/p/edit", "${requests[0].method} ${requests[0].url.encodedPath}")
        assertEquals(
            listOf("""{"edit":$EDIT_BODY,"version":2}""", """{"edit":null,"version":3}"""),
            requests.map { it.body!!.utf8() },
        )

        reply("""{"error":"Someone else edited this photo.","code":"photo_edited"}""", 412)
        reply(photo)
        assertEquals(
            Problem.PhotoEdited(Photo("p", "p.jpg", edit = edit, editVersion = 3)),
            problem { api.editPhoto("a", "p", null, 2) },
        )
        reply("""{"error":"The edited photo could not be created."}""", 503)
        assertEquals(503, (problem { api.editPhoto("a", "p", null, 2) } as Problem.Failed).status)
    }

    @Test
    fun `marks favorites and collects them from pages that can be empty`() = runBlocking {
        repeat(2) { reply("""{"favorite":true}""") }
        api.setFavorite("a", "p", true)
        api.setFavorite("a", "p", false)
        assertEquals(
            listOf("PUT /api/albums/a/photos/p/favorite", "DELETE /api/albums/a/photos/p/favorite"),
            List(2) { server.takeRequest() }.map { "${it.method} ${it.url.encodedPath}" },
        )
        reply("""{"items":[],"cursor":"next"}""")
        reply("""{"items":[{"id":"p","name":"p.jpg","albumId":"a","albumTitle":"Alps","favorite":true}],"cursor":null}""")
        assertEquals(listOf(Favorite(Photo("p", "p.jpg", isFavorite = true), "a", "Alps")), api.favorites())
        assertEquals(listOf(null, "next"), List(2) { server.takeRequest() }.map { it.url.queryParameter("cursor") })
    }

    @Test
    fun `saves photo dates in groups that the API accepts`() = runBlocking {
        repeat(2) { reply("""{"items":[],"album":{"id":"a","title":"Alps","role":null}}""") }
        api.setPhotoDate("a", List(51) { "p$it" }, "1987-07")
        val requests = List(2) { server.takeRequest() }
        assertEquals(listOf("PATCH /api/albums/a/photos"), requests.map { "${it.method} ${it.url.encodedPath}" }.distinct())
        assertEquals("""{"photoIds":["p50"],"date":"1987-07"}""", requests[1].body!!.utf8())
    }

    @Test
    fun `explains when the gallery service cannot save dates yet`() {
        reply("", status = 404)
        assertEquals(
            Problem.Failed(404, "This gallery service cannot save photo dates yet. Nothing was changed."),
            problem { api.setPhotoDate("a", listOf("p"), "1987") },
        )
        reply("""{"error":"Photo not found."}""", status = 404)
        assertEquals(Problem.Failed(404, "Photo not found."), problem { api.setPhotoDate("a", listOf("p"), "1987") })
    }

    @Test
    fun `asks once for a fresh token when the API refuses the cached one`() = runBlocking {
        reply("""{"error":"Your session is invalid or expired. Sign in again."}""", status = 401)
        reply("""{"items":[],"cursor":null}""")
        assertEquals(emptyList<Album>(), api.albums())
        assertEquals("Bearer cached", server.takeRequest().headers["Authorization"])
        assertEquals("Bearer fresh", server.takeRequest().headers["Authorization"])

        repeat(2) { reply("""{"error":"Your session does not belong to this application."}""", status = 401) }
        assertEquals(Problem.SignedOut("Your session does not belong to this application."), problem { api.albums() })
        assertEquals(4, server.requestCount)
    }

    @Test
    fun `sends nothing without a token`() {
        token = { null }
        assertEquals(Problem.SignedOut(null), problem { api.albums() })
        token = { throw IOException("No connection to the sign-in service") }
        assertEquals(Problem.Offline, problem { api.albums() })
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `tells failures apart`() {
        reply("""{"error":"Join an album.","code":"no_membership"}""", status = 403)
        assertEquals(Problem.NoAccess, problem { api.albums() })
        reply("""{"error":"Album not found."}""", status = 404)
        assertEquals(Problem.Failed(404, "Album not found."), problem { api.album("a") })
        reply("<html>Bad gateway</html>", status = 502)
        assertEquals(Problem.Failed(502, null), problem { api.albums() })
        server.close()
        assertEquals(Problem.Offline, problem { api.albums() })
    }

    @Test
    fun `never takes the token to another address`() {
        server.enqueue(MockResponse(302, headersOf("Location", server.url("/elsewhere").toString())))
        assertEquals(Problem.Failed(302, null), problem { api.albums() })
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `refuses replies that make no sense`() {
        reply("not JSON")
        assertEquals(Problem.InvalidResponse, problem { api.albums() })
        // A member's album has more than an ID and a title.
        reply("""{"id":"a","title":"Alps","role":"Reader"}""")
        assertEquals(Problem.InvalidResponse, problem { api.album("a") })
        // The same page again and again would never end.
        repeat(2) { reply("""{"items":[],"cursor":"same"}""") }
        assertEquals(Problem.InvalidResponse, problem { api.photos("a") })
    }

    @Test
    fun `accepts photo links to Azure storage only`() = runBlocking {
        val image = PhotoImage("a", "p", PhotoVariant.Preview)
        reply("""{"url":"https://galleb.blob.core.windows.net/photos/p?sig=1","expiresOn":"2026-07-14T10:05:00.000Z"}""")
        val link = api.photoLink(image)
        assertEquals("/api/albums/a/photos/p/preview", server.takeRequest().url.encodedPath)
        assertEquals("galleb.blob.core.windows.net", link.url.host)
        assertEquals(Instant.parse("2026-07-14T10:05:00Z"), link.expires)

        for (url in listOf(
            "http://galleb.blob.core.windows.net/p",
            "https://blob.core.windows.net.example.com/p",
            "https://example.com/p",
            "file:///p",
        )) {
            reply("""{"url":"$url","expiresOn":"2026-07-14T10:05:00Z"}""")
            assertEquals(url, Problem.InvalidResponse, problem { api.photoLink(image) })
        }
    }

    @Test
    fun `mutations use record etags and server permissions`() = runBlocking {
        val albumJson = """{"id":"a","title":"Alps","role":"Admin","description":"","location":"","date":"","photoCount":0,"etag":"v2"}"""
        reply("""{"items":[$albumJson],"cursor":null,"canCreate":true}""")
        val album = api.albums().single()
        org.junit.Assert.assertTrue(api.canCreateAlbums)
        server.takeRequest()
        reply(albumJson)
        api.updateAlbum(album, AlbumInput("New", "", "", ""))
        val edit = server.takeRequest()
        assertEquals("PATCH", edit.method)
        assertEquals("v2", edit.headers["If-Match"])
        assertEquals("""{"title":"New","description":"","location":"","date":""}""", edit.body!!.utf8())

        reply("""{"items":[{"id":"m","name":"Member","email":"member@example.com","role":"Reader","isSelf":false,"etag":"m1"}],"cursor":null}""")
        val member = api.members("a").single()
        assertEquals("/api/albums/a/users", server.takeRequest().url.encodedPath)
        reply("""{"id":"m","name":"Member","email":"member@example.com","role":"Contributor","isSelf":false,"etag":"m2"}""")
        assertEquals(Role.Contributor, api.setRole("a", member, Role.Contributor).role)
        val role = server.takeRequest()
        assertEquals("m1", role.headers["If-Match"])
        assertEquals("""{"role":"Contributor"}""", role.body!!.utf8())
        reply("", 204)
        api.removeMember("a", member)
        assertEquals("m1", server.takeRequest().headers["If-Match"])
        reply("", 204)
        assertEquals(Deletion(), api.deleteAlbum(album))
        assertEquals("v2", server.takeRequest().headers["If-Match"])
    }

    @Test
    fun `uploads original bytes with stable ordering and encoded filename`() = runBlocking {
        val bytes = byteArrayOf(0, 1, 2, 127, 0xff.toByte())
        reply("""{"id":"ordered-p"}""", 201)
        val progress = mutableListOf<Long>()
        val id = api.upload("album/id", "batch-uuid", 7, "été + photo.heic", UploadFile("photo", bytes).body(progress::add))
        assertEquals("ordered-p", id)
        val request = server.takeRequest()
        assertEquals("/api/albums/album%2Fid/photos", request.url.encodedPath)
        assertEquals("batch-uuid", request.url.queryParameter("batch"))
        assertEquals("7", request.url.queryParameter("index"))
        assertEquals("%C3%A9t%C3%A9%20%2B%20photo.heic", request.headers["X-Photo-Name"])
        assertEquals("application/octet-stream", request.headers["Content-Type"])
        org.junit.Assert.assertArrayEquals(bytes, request.body!!.toByteArray())
        assertEquals(listOf(5L), progress)
    }

    @Test
    fun `cover and photo deletion keep server errors and cleanup status`() = runBlocking {
        reply("""{"id":"a","title":"Alps","role":"Reader","description":"","location":"","date":"","photoCount":1}""")
        reply("""{"error":"Only Admins and Contributors may edit this album."}""", 403)
        api.album("a")
        assertEquals(Problem.Failed(403, "Only Admins and Contributors may edit this album."), problem { api.setCover("a", "p") })
        server.takeRequest()
        val cover = server.takeRequest()
        assertEquals("PUT", cover.method)
        assertEquals("""{"photoId":"p"}""", cover.body!!.utf8())
        reply("""{"cleanupPending":true,"album":{}}""")
        assertEquals(Deletion(true), api.deletePhoto("a", "p"))
        assertEquals("DELETE", server.takeRequest().method)
        reply("""{"error":"The album or membership changed. Reload before retrying."}""", 412)
        assertEquals(Problem.Failed(412, "The album or membership changed. Reload before retrying."), problem {
            api.updateAlbum(Album("a", "Alps", null), AlbumInput("New", "", "", ""))
        })
    }

    @Test
    fun `reads the recycle bin with the latest deletion first`() = runBlocking {
        fun binned(id: String, deletedAt: String) = """{"id":"$id","name":"$id.jpg","canDelete":true,"date":"1987",
            "deletedAt":"$deletedAt","deletedBy":"Eva","expiresAt":"2027-01-20T10:00:00.000Z"}"""
        reply("""{"items":[${binned("p", "2026-12-20T10:00:00.000Z")}],"cursor":"next"}""")
        reply("""{"items":[${binned("q", "2026-12-21T10:00:00.000Z")}],"cursor":null}""")
        val bin = api.recycleBin("a")
        assertEquals(listOf("q", "p"), bin.map { it.photo.id })
        assertEquals(
            BinnedPhoto(Photo("p", "p.jpg", true, date = "1987"), "2026-12-20T10:00:00.000Z", "Eva", "2027-01-20T10:00:00.000Z"),
            bin[1],
        )
        assertEquals(listOf("/api/albums/a/bin"), List(2) { server.takeRequest().url.encodedPath }.distinct())
        val expiry = Instant.parse("2027-01-20T10:00:00Z")
        assertEquals(listOf(30, 2, 1, 1), listOf(30 * 24L, 25, 24, -5).map { bin[0].daysLeft(expiry.minusSeconds(it * 3600)) })

        reply("""{"items":[${binned("p", "yesterday")}],"cursor":null}""")
        assertEquals(Problem.InvalidResponse, problem { api.recycleBin("a") })
        server.takeRequest()
        reply("""{"url":"https://galleb.blob.core.windows.net/p","expiresOn":"2026-07-14T10:05:00.000Z"}""")
        api.photoLink(PhotoImage("a", "p", PhotoVariant.Thumbnail, isBinned = true))
        assertEquals("/api/albums/a/bin/p/thumbnail", server.takeRequest().url.encodedPath)
    }

    @Test
    fun `restores and permanently deletes photos of the recycle bin`() = runBlocking {
        reply("""{"photo":{"id":"p","name":"p.jpg"},"album":{}}""", 201)
        api.restorePhoto("a", "p")
        reply("""{"cleanupPending":true,"album":{}}""")
        assertEquals(Deletion(true), api.deletePermanently("a", "p"))
        val until = "2026-12-21T10:00:00.000Z"
        reply("""{"cleanupPending":true,"remaining":true,"album":{}}""")
        reply("""{"cleanupPending":false,"remaining":false,"album":{}}""")
        assertEquals(Deletion(true), api.emptyBin("a", until))
        val requests = List(4) { server.takeRequest() }
        assertEquals(
            listOf("POST /api/albums/a/bin/p/restore", "DELETE /api/albums/a/bin/p", "DELETE /api/albums/a/bin", "DELETE /api/albums/a/bin"),
            requests.map { "${it.method} ${it.url.encodedPath}" },
        )
        assertEquals(listOf(until, until), requests.drop(2).map { it.url.queryParameter("until") })
    }

    @Test
    fun `looks for identical photos in groups that the API accepts`() = runBlocking {
        reply("""{"items":[{"digest":"d1","id":"p","name":"p.jpg","inBin":true}]}""", 201)
        reply("""{"items":[{"digest":"d201","id":"q","name":"q.jpg","inBin":false}]}""", 201)
        val digests = (1..201).map { "d$it" }
        assertEquals(
            listOf(KnownPhoto("d1", "p", "p.jpg", inBin = true), KnownPhoto("d201", "q", "q.jpg")),
            api.findPhotos("a", digests + digests),
        )
        val requests = List(2) { server.takeRequest() }
        assertEquals(listOf("POST /api/albums/a/duplicates"), requests.map { "${it.method} ${it.url.encodedPath}" }.distinct())
        assertEquals("""{"digests":["d201"]}""", requests[1].body!!.utf8())
    }

    private fun reply(body: String, status: Int = 200) = server.enqueue(MockResponse(code = status, body = body))

    @Test
    fun `moves photos and tells which stayed`() = runBlocking {
        reply(
            """{"items":[{"id":"p","status":"moved","newId":"n"},{"id":"q","status":"skipped","reason":"gone"},
                {"id":"r","status":"skipped","reason":"forbidden"},{"id":"s","status":"failed","reason":"retry"}],
                "cleanupPending":true}""", 201,
        )
        assertEquals(
            mapOf(
                "p" to PhotoOutcome.Done, "q" to PhotoOutcome.Skipped(SkipReason.Gone),
                "r" to PhotoOutcome.Skipped(SkipReason.Forbidden), "s" to PhotoOutcome.Failed,
            ),
            api.movePhotos("a", listOf("p", "q", "r", "s"), "b"),
        )
        val request = server.takeRequest()
        assertEquals("POST /api/albums/a/move", "${request.method} ${request.url.encodedPath}")
        assertEquals("""{"photoIds":["p","q","r","s"],"targetAlbumId":"b"}""", request.body!!.utf8())
    }

    @Test
    fun `tells where a photo moved to only when the gallery service does`() = runBlocking {
        reply("""{"error":"Moved.","code":"photo_moved","movedTo":{"albumId":"b","photoId":"n"}}""", 404)
        val moved = problem { api.photo("a", "p") } as Problem.Failed
        assertEquals(true to PhotoPlace("b", "n"), moved.isMoved to moved.movedTo)
        reply("""{"error":"Moved.","code":"photo_moved"}""", 404)
        val unknown = problem { api.photo("a", "p") } as Problem.Failed
        assertEquals(true to null, unknown.isMoved to unknown.movedTo)
    }

    @Test
    fun `storage access requires true on the final album page and does not use album roles`() = runBlocking {
        reply("""{"items":[],"cursor":null,"canCreate":true,"canViewStorage":true}""")
        assertEquals(AlbumListing(emptyList(), true, true), api.albumListing())
        assertEquals(true, api.canCreateAlbums)
        reply("""{"items":[],"cursor":"next","canViewStorage":true}""")
        reply("""{"items":[],"cursor":null}""")
        assertEquals(false, api.albumListing().canViewStorage)
        assertEquals(false, api.canCreateAlbums)
        for (flag in listOf("", ""","canViewStorage":false""", ""","canViewStorage":null""")) {
            reply("""{"items":[{"id":"a","title":"Alps","role":"Admin","description":"","location":"",
                "date":"","photoCount":0,"coverPhotoId":null}],"cursor":null$flag}""")
            assertEquals(false, api.albumListing().canViewStorage)
        }

        @Test
        fun `album listing retains create capability while storage uses the final page`() = runBlocking {
            reply("""{"items":[],"cursor":"next","canCreate":true,"canViewStorage":true}""")
            reply("""{"items":[],"cursor":null,"canCreate":false,"canViewStorage":false}""")
            assertEquals(AlbumListing(emptyList(), true, false), api.albumListing())
            assertEquals(true, api.canCreateAlbums)
            reply("""{"items":[],"cursor":null,"canCreate":false,"canViewStorage":true}""")
            assertEquals(AlbumListing(emptyList(), false, true), api.albumListing())
            assertEquals(false, api.canCreateAlbums)
        }
        reply("""{"items":[],"cursor":null,"canViewStorage":"true"}""")
        assertEquals(false, api.albumListing().canViewStorage)
    }

    @Test
    fun `reads authenticated storage with separate table estimate and validates totals`() = runBlocking {
        val files = """{"original":1024,"preview":512,"thumbnail":128,"total":1664}"""
        val zero = """{"original":0,"preview":0,"thumbnail":0,"total":0}"""
        val body = """{"measuredAt":"2026-12-27T12:00:00Z","albums":[
            {"id":"a","title":"Alps","original":1024,"preview":512,"thumbnail":128,"total":1664}],
            "unassigned":$zero,"blobs":$files,"tableEstimate":100}"""
        reply(body)
        val measured = api.storage()
        assertEquals(1664L, measured.blobs.total)
        assertEquals(100L, measured.tableEstimate)
        val request = server.takeRequest()
        assertEquals("/api/storage", request.url.encodedPath)
        assertEquals("Bearer cached", request.headers["Authorization"])
        for (invalid in listOf(
            body.replace("2026-12-27T12:00:00Z", "invalid"),
            body.replace("\"tableEstimate\":100", "\"tableEstimate\":-1"),
            body.replace("\"total\":1664", "\"total\":0"),
            body.replace("\"blobs\":$files", "\"blobs\":$zero"),
            body.replace("\"original\":1024", "\"original\":9223372036854775807"),
        )) {
            reply(invalid)
            assertEquals(Problem.InvalidResponse, problem { api.storage() })
        }
        reply("""{"error":"Global administrator only."}""", 403)
        assertEquals(Problem.Failed(403, "Global administrator only."), problem { api.storage() })
    }

    private fun problem(call: suspend () -> Unit): Problem =
        assertThrows(GalleryException::class.java) { runBlocking { call() } }.problem
}
