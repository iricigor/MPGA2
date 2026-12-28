package online.iric.galleb.gallery

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.core.graphics.createBitmap
import java.io.ByteArrayOutputStream
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlin.math.min

/**
 * The demo with four albums already in it, three of which fictional people share. They have the same content as on the website.
 *
 * @param today some photos were taken on this day in earlier years.
 * @param films reads a picture of the film album when somebody first looks at it.
 */
fun sampleGallery(
    name: String,
    email: String,
    today: LocalDate = LocalDate.now(),
    films: (String) -> ByteArray = { error("This demo has no pictures from films.") },
) = DemoGallery(name, email).apply {
    val added = ago(8, 17, 20)
    val noraAdded = ago(6, 9, 12)
    val lukaAdded = ago(4, 18, 40)
    val selfAdded = ago(3, 7, 5)
    val invited = ago(1, 20, 15)
    val nora = member("Nora Sample", "nora@example.com", Role.Contributor, added)
    val luka = member("Luka Sample", "luka@example.com", Role.Contributor, added)
    val mira = member("Mira Sample", "mira@example.com", Role.Reader, invited).copy(isPending = true)
    val album = AlbumInput("Sample weekend", "Drawn pictures from fictional people.", "Sampleton", "")
    val onTheHills = listOf(Figure(Look.Nora, 0.3, 0.55, 0.08), Figure(Look.Luka, 0.47, 0.5, 0.085))
    val onTheWalk = listOf(
        Figure(Look.Nora, 0.27, 0.58, 0.075), Figure(Look.Luka, 0.44, 0.52, 0.08), Figure(Look.Ida, 0.6, 0.6, 0.07),
    )
    val atTheLake = listOf(Figure(Look.Luka, 0.4, 0.62, 0.1))
    val photos = listOf(
        Landscape(1200, 800, sky = 0xFFF7CFA8, sun = 0xFFFFF4D6, hills = 0xFF8A6F8F, ground = 0xFF4D5B4A, onTheHills)
            .photo(
                "Morning hills.jpg", "2026-08-14", noraAdded, nora.asUploader(),
                "First light over the hills. Worth getting up at five.", listOf("Hills", "Sunrise"),
            ),
        Landscape(800, 1100, sky = 0xFFA9D3EA, sun = 0xFFFFF8DC, hills = 0xFF4F7F86, ground = 0xFF2F5D3A)
            .photo("Pine ridge.jpg", "2026-08-14", noraAdded, nora.asUploader(), tags = listOf("Hills", "Pines")),
        Landscape(1200, 800, sky = 0xFF5A4A78, sun = 0xFFF6B26B, hills = 0xFF33304F, ground = 0xFF1D2433, onTheWalk)
            .photo("Evening walk.jpg", "2026-08-15", lukaAdded, luka.asUploader()),
        Landscape(1000, 800, sky = 0xFFCFE8EF, sun = 0xFFFFE9A8, hills = 0xFF7FA08A, ground = 0xFF3F7EA6, atTheLake)
            .photo(
                "Lakeside.jpg", "2026-08-15", lukaAdded, luka.asUploader(),
                "The water was colder than it looks.", listOf("Lake", "Swimming"), isFavorite = true,
            ),
        // Nobody is tagged in the last two, so that there is somebody left to tag.
        Landscape(
            1200, 700, sky = 0xFFE8D5E0, sun = 0xFFFFFFFF, hills = 0xFFA07A8C, ground = 0xFF6B8056,
            listOf(Figure(Look.Luka, 0.36, 0.52, 0.085), Figure(Look.Nora, 0.55, 0.56, 0.08)),
        )
            .photo("Way home.jpg", "2026-08-16", selfAdded, self),
        // As in galleries with photos from before uploaders were recorded.
        Landscape(
            1100, 800, sky = 0xFFE6DCC3, sun = 0xFFF3ECD8, hills = 0xFFA8987A, ground = 0xFF7D6F55,
            listOf(Figure(Look.Ida, 0.42, 0.5, 0.09)),
        )
            .photo("Old postcard.jpg", "1998-07", "2026-08-18T07:06:00Z", uploader = null),
    )
    fun photosOf(person: Uploader) = photos.map { it.photo }.filter { it.uploader == person }.map { it.id }
    val (byNora, byLuka) = listOf(nora.asUploader(), luka.asUploader())
    addSample(
        album,
        others = listOf(nora, luka, mira),
        photos,
        activity = listOf(
            ActivityEntry(ActivityType.MemberAdded, self, added, person = byNora, role = Role.Contributor),
            ActivityEntry(ActivityType.MemberAdded, self, added, person = byLuka, role = Role.Reader),
            ActivityEntry(ActivityType.MemberJoined, byNora, ago(7, 19, 48)),
            ActivityEntry(ActivityType.PhotosAdded, byNora, noraAdded, photoIds = photosOf(byNora)),
            ActivityEntry(ActivityType.MemberJoined, byLuka, ago(5, 8, 30)),
            ActivityEntry(
                ActivityType.MemberRole, self, ago(5, 12, 2), person = byLuka, role = Role.Contributor, previousRole = Role.Reader,
            ),
            ActivityEntry(ActivityType.PhotosAdded, byLuka, lukaAdded, photoIds = photosOf(byLuka)),
            ActivityEntry(ActivityType.PhotosAdded, self, selfAdded, photoIds = photosOf(self)),
            ActivityEntry(ActivityType.AlbumRenamed, byNora, ago(2, 21, 10), title = album.title, previousTitle = "Weekend"),
            ActivityEntry(ActivityType.MemberAdded, self, invited, person = mira.asUploader(), role = Role.Reader),
        ),
    )
    addSampleResponses(
        "Morning hills.jpg",
        listOf(Reaction("❤️", luka.asUploader()), Reaction("🎉", nora.asUploader())),
        listOf(
            SampleComment(luka.asUploader(), "The colors were exactly like this. Was it really only six o'clock?", ago(5, 10, 2)),
            SampleComment(nora.asUploader(), "Ten past six. You were still asleep in the tent!", ago(5, 10, 15)),
        ),
    )
    addSampleResponses("Evening walk.jpg", listOf(Reaction("😮", nora.asUploader())))
    addSampleResponses(
        "Lakeside.jpg",
        listOf(Reaction("❤️", nora.asUploader())),
        listOf(SampleComment(nora.asUploader(), "Let's go back there next summer.", ago(4, 20, 31))),
    )
    addSampleResponses("Way home.jpg", listOf(Reaction("😢", luka.asUploader())))
    for ((name, figures) in listOf("Morning hills.jpg" to onTheHills, "Evening walk.jpg" to onTheWalk, "Lakeside.jpg" to atTheLake)) {
        val photo = photos.first { it.photo.name == name }.photo
        addSampleFaces(name, figures.map { it.look.title to it.face(photo.width, photo.height) })
    }
    addSampleFaces("Pine ridge.jpg", listOf(Look.Nora.title to null))
    addAutumnAlbum(nora, luka)
    addFilmAlbum(films)
    addTripsAlbum(nora, today)
}

/** A second album, so that there is something to search through, and a place to move photos to. */
private fun DemoGallery.addAutumnAlbum(nora: Member, luka: Member) {
    val added = ago(20, 18, 30)
    val noraAdded = ago(19, 20, 25)
    val lukaAdded = ago(18, 9, 40)
    val selfAdded = ago(18, 21, 15)
    val hills = "10.00000, -30.00000"
    val photos = listOf(
        Landscape(1200, 800, sky = 0xFFD9E4EC, sun = 0xFFFFF3C9, hills = 0xFFB07A4A, ground = 0xFF7A5A3A)
            .photo(
                "Road to Šarac.jpg", "", noraAdded, nora.asUploader(), tags = listOf("Hills", "Road"),
                captured = "2025-10-11 09:24", camera = "Samplecam One", location = hills,
            ),
        Landscape(800, 1100, sky = 0xFFF3D9A4, sun = 0xFFFFF6DD, hills = 0xFFA3562F, ground = 0xFF5E3A24)
            .photo(
                "Chestnut woods.jpg", "", noraAdded, nora.asUploader(), "We came home with full pockets.", listOf("Woods"),
                captured = "2025-10-11 15:05", camera = "Samplecam One", location = hills,
            ),
        Landscape(1200, 700, sky = 0xFFCDD3D6, sun = 0xFFEEF0EE, hills = 0xFF94A3A6, ground = 0xFF6F8790)
            .photo(
                "Lake in the fog.jpg", "", lukaAdded, luka.asUploader(), "Somewhere behind this is the other shore.",
                listOf("Lake", "Fog"), captured = "2025-10-12 07:40", camera = "Samplecam Pocket",
            ),
        Landscape(1200, 800, sky = 0xFFF0C9A0, sun = 0xFFFFE2AD, hills = 0xFF8C5A4A, ground = 0xFF6D7A3C)
            .photo("Vineyards.jpg", "2025-10-12", selfAdded, self, tags = listOf("Hills")),
    )
    fun added(person: Uploader, at: String) = ActivityEntry(
        ActivityType.PhotosAdded, person, at, photoIds = photos.map { it.photo }.filter { it.uploader == person }.map { it.id },
    )
    addSample(
        AlbumInput("Autumn in Šarac", "More drawn pictures, from a fictional town.", "Šarac", ""),
        others = listOf(nora, luka).map { it.copy(addedAt = added) },
        photos,
        activity = listOf(added(nora.asUploader(), noraAdded), added(luka.asUploader(), lukaAdded), added(self, selfAdded)),
        isSeen = true,
    )
    // Names belong to one album: this Nora is not the one of the other album.
    addSampleFaces("Chestnut woods.jpg", listOf(Look.Nora.title to null))
}

/** Face recognition needs more of a face than the drawings have. These are characters of an animated film. */
private fun DemoGallery.addFilmAlbum(films: (String) -> ByteArray) {
    val titles = listOf(
        "Victoria and Rex", "Phil and Jay", "Rex and Jay", "Ellie", "All five", "All five again", "Looking up", "Ellie at the back",
    )
    val photos = titles.mapIndexed { index, title ->
        val photo = Photo(
            UUID.randomUUID().toString(), "$title.webp", canDelete = true, contentType = "image/webp",
            date = "2021-10", uploadedAt = ago(30, 19, index), width = 1200, height = 503, uploader = self,
            description = Description("", emptyList(), canEdit = true),
        )
        SamplePhoto(photo) {
            val bytes = films("${title.lowercase().replace(' ', '-')}.webp")
            StoredFile(PhotoDetails(photo.name, "image/webp", bytes.size.toLong(), 1200, 503, emptyList()), bytes)
        }
    }
    addSample(
        AlbumInput(
            "Sprite Fright",
            "Pictures from the animated film by Blender Studio, studio.blender.org, licensed under CC BY 4.0. " +
                "Turn on face recognition in the details to try it here.",
            "", "",
        ),
        others = emptyList(),
        photos,
        activity = listOf(ActivityEntry(ActivityType.PhotosAdded, self, ago(30, 19, 8), photoIds = photos.map { it.photo.id })),
        isSeen = true,
    )
    addSampleFaces("Victoria and Rex.webp", listOf("Victoria" to FaceArea(0.09, 0.47, 0.085, 0.23)))
}

/** A fourth album, for the map, the calendar and "On this day". */
private fun DemoGallery.addTripsAlbum(nora: Member, today: LocalDate) {
    val added = ago(12, 17, 35)
    val sameDay = todayInEarlierYears(8, today)
    val photos = listOf(
        Landscape(
            1200, 800, sky = 0xFFBFE0F0, sun = 0xFFFFF6CF, hills = 0xFF8FA3A8, ground = 0xFF5F8FA8,
            listOf(Figure(Look.Nora, 0.45, 0.6, 0.09)),
        )
            .photo(
                "Bridge at noon.jpg", "", added, self, tags = listOf("City"),
                captured = "${sameDay[2]} 12:03", location = "50.08650, 14.41140",
            ),
        Landscape(1200, 800, sky = 0xFFF6D7A7, sun = 0xFFFFF1C4, hills = 0xFF90806A, ground = 0xFF4F7D92)
            .photo(
                "River bend.jpg", "", added, self, tags = listOf("City"),
                captured = "${sameDay[2]} 16:40", location = "50.08300, 14.41300",
            ),
        Landscape(800, 1100, sky = 0xFFCFE3EA, sun = 0xFFFFFBE6, hills = 0xFFC49A62, ground = 0xFF48663F)
            .photo(
                "Sandstone towers.jpg", "", added, self, "Three hundred steps to the top.",
                captured = "${sameDay[4]} 10:15", location = "50.88400, 14.28200",
            ),
        Landscape(1200, 700, sky = 0xFF2C3358, sun = 0xFFF3E3A2, hills = 0xFF23284A, ground = 0xFF1A3A56)
            .photo("Harbor lights.jpg", "", added, self, captured = "${sameDay[7]} 21:30", location = "45.65000, 13.76600"),
        Landscape(1200, 800, sky = 0xFF9FD4EF, sun = 0xFFFFF9DD, hills = 0xFFE6D9BD, ground = 0xFF2F8FAE)
            .photo(
                "White cliffs.jpg", "", added, self, tags = listOf("Coast"),
                captured = "2019-06-21 11:20", location = "37.08700, -8.66900",
            ),
        Landscape(1200, 800, sky = 0xFFF2B9A0, sun = 0xFFFFDF8A, hills = 0xFF5B6684, ground = 0xFF34566B)
            .photo(
                "Midnight sun.jpg", "", added, self, tags = listOf("Coast"),
                captured = "2019-07-02 23:58", location = "68.20900, 13.57800",
            ),
        Landscape(1000, 800, sky = 0xFFE3EBF2, sun = 0xFFFFFFFF, hills = 0xFFB9C6D3, ground = 0xFFF4F7FA)
            .photo("First snow.jpg", "2019-12", added, self, location = "49.17900, 20.08800"),
        Landscape(1100, 800, sky = 0xFFE9DFC8, sun = 0xFFF6EFDC, hills = 0xFFB3A27F, ground = 0xFF8A7B5C)
            .photo("Found in a box.jpg", "2004", added, self),
    )
    addSample(
        AlbumInput("Trips over the years", "Drawn pictures from places that do exist.", "", ""),
        others = listOf(nora.copy(role = Role.Reader, addedAt = ago(12, 18, 0))),
        photos,
        activity = listOf(ActivityEntry(ActivityType.PhotosAdded, self, added, photoIds = photos.map { it.photo.id })),
        isSeen = true,
    )
}

/** This day of the year in the [count] latest earlier years that have it, which matters on 29 February. */
internal fun todayInEarlierYears(count: Int, today: LocalDate): List<LocalDate> =
    generateSequence(1L) { it + 1 }.map(today::minusYears).filter { it.dayOfMonth == today.dayOfMonth }.take(count).toList()

/** A time of day some days ago. Activity is kept for a limited time, so fixed dates would grow too old. */
private fun ago(days: Long, hour: Int, minute: Int): String =
    LocalDate.now().minusDays(days).atTime(hour, minute).atZone(ZoneId.systemDefault()).toInstant().toString()

private fun member(name: String, email: String, role: Role, addedAt: String) =
    Member(UUID.randomUUID().toString(), name, email, role, isSelf = false, etag = "", addedAt = addedAt)

/** Activity never shows an email address. */
internal fun Member.asUploader() = Uploader(id, knownName.orEmpty())

/** A drawn picture, so that the demo needs neither real photos nor the network. */
private class Landscape(
    val width: Int,
    val height: Int,
    val sky: Long,
    val sun: Long,
    val hills: Long,
    val ground: Long,
    val people: List<Figure> = emptyList(),
) {
    fun photo(
        name: String, date: String, uploadedAt: String, uploader: Uploader?,
        caption: String = "", tags: List<String> = emptyList(), isFavorite: Boolean = false,
        captured: String = "", camera: String = "", location: String = "",
    ): SamplePhoto {
        val properties = listOf(DATE_TAKEN to captured, CAMERA to camera, LOCATION to location).filter { it.second.isNotEmpty() }
        val photo = Photo(
            UUID.randomUUID().toString(), name, canDelete = true, contentType = "image/jpeg",
            date = date, captured = captured.asCaptured(), uploadedAt = uploadedAt, width = width, height = height, uploader = uploader,
            description = Description(caption, tags, canEdit = true), isFavorite = isFavorite, location = Coordinates.parse(location),
        )
        return SamplePhoto(photo, properties) {
            val bytes = draw()
            StoredFile(PhotoDetails(name, "image/jpeg", bytes.size.toLong(), width, height, properties), bytes)
        }
    }

    private fun draw(): ByteArray {
        val bitmap = createBitmap(width, height)
        val canvas = Canvas(bitmap)
        val w = width / 100f
        val h = height / 100f
        canvas.drawColor(sky.toInt())
        canvas.drawCircle(70 * w, 28 * h, 9 * min(w, h), paint(sun))
        canvas.drawPath(area(65 * h) {
            lineTo(28 * w, 36 * h)
            lineTo(50 * w, 60 * h)
            lineTo(74 * w, 42 * h)
            lineTo(100 * w, 66 * h)
        }, paint(hills))
        canvas.drawPath(area(74 * h) { quadTo(50 * w, 62 * h, 100 * w, 78 * h) }, paint(ground))
        people.forEach { it.draw(canvas) }
        return ByteArrayOutputStream().also {
            bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it)
            bitmap.recycle()
        }.toByteArray()
    }

    /** Everything below the [edge], which begins at the left side at [top]. */
    private fun area(top: Float, edge: Path.() -> Unit) = Path().apply {
        moveTo(0f, top)
        edge()
        lineTo(width.toFloat(), height.toFloat())
        lineTo(0f, height.toFloat())
        close()
    }

    private fun paint(color: Long) = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = color.toInt() }
}
