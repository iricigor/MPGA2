package online.iric.galleb.gallery

import java.text.Collator
import java.util.Locale
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

data class NamedAlbum(val id: String, val title: String)

/** The people of one album whose viewer may add photos to it or manage it. */
data class AlbumMembers(val album: NamedAlbum, val members: List<Member>)

data class FailedMembers(val album: NamedAlbum, val problem: Problem)

data class LoadedMembers(val albums: List<AlbumMembers> = emptyList(), val failed: List<FailedMembers> = emptyList())

/** What one person may do in one album. */
data class Access(val album: NamedAlbum, val role: Role, val isPending: Boolean)

/**
 * @property name null when only the email address is known.
 * @property names all names of the person, which can differ between albums.
 */
data class PersonAccess(
    val email: String,
    val name: String?,
    val names: List<String>,
    val isSelf: Boolean,
    val albums: List<Access>,
)

/** @property role null for any role. */
data class AccessFilter(
    val text: String = "",
    val albumId: String = "",
    val role: Role? = null,
    val invitedOnly: Boolean = false,
) {
    val isActive: Boolean get() = text.isNotBlank() || albumId.isNotEmpty() || role != null || invitedOnly
}

/** The albums whose people the viewer sees on the page about all albums. */
fun List<Album>.withVisibleAccess(): List<NamedAlbum> =
    filter { it.details?.role?.canEdit == true }.map { NamedAlbum(it.id, it.title) }

/**
 * Loads the people of each album, a few albums at a time. An album that turns out to be closed to the viewer, or open
 * only for reading, is left out as if it was never asked for. Every other failure is reported with its album.
 */
suspend fun loadMembers(albums: List<NamedAlbum>, load: suspend (albumId: String) -> List<Member>): LoadedMembers = coroutineScope {
    val limit = Semaphore(4)
    val results = albums.map { album ->
        async {
            try {
                AlbumMembers(album, limit.withPermit { load(album.id) })
            } catch (e: GalleryException) {
                FailedMembers(album, e.problem)
            }
        }
    }.awaitAll()
    LoadedMembers(
        // The role may have changed since the list of albums was loaded.
        results.filterIsInstance<AlbumMembers>().filter { found -> found.members.find { it.isSelf }?.role?.canEdit == true },
        results.filterIsInstance<FailedMembers>().filterNot { it.problem.isClosed }
            .sortedWith(compareBy(Collator.getInstance()) { it.album.title }),
    )
}

private val Problem.isClosed: Boolean
    get() = this == Problem.NoAccess || this is Problem.Failed && (status == 403 || status == 404)

/** Lists each email address once, by name, with the albums by title. */
fun List<AlbumMembers>.byPerson(): List<PersonAccess> {
    val order = Collator.getInstance()
    return sortedWith(compareBy(order) { it.album.title })
        .flatMap { (album, members) -> members.map { album to it } }
        .groupBy { (_, member) -> member.email.trim().lowercase(Locale.ROOT) }
        .values
        .map { entries ->
            // Whoever has signed in may have brought the name of their account, so it goes before a name on an invitation.
            val names = entries.map { it.second }.sortedBy { it.isPending }.mapNotNull { it.knownName }.distinct()
            PersonAccess(
                entries.first().second.email,
                names.firstOrNull(),
                names,
                entries.any { it.second.isSelf },
                entries.map { (album, member) -> Access(album, member.role, member.isPending) },
            )
        }
        .sortedWith(compareBy<PersonAccess, String>(order) { it.name ?: it.email }.thenBy { it.email })
}

/** The people who match, each with only the albums that match. One album has to meet all conditions about albums. */
fun List<PersonAccess>.matching(filter: AccessFilter): List<PersonAccess> {
    val wanted = fold(filter.text.trim())
    return filter { person -> (person.names + person.email).any { wanted in fold(it) } }
        .map { person ->
            person.copy(
                albums = person.albums.filter {
                    (filter.albumId.isEmpty() || it.album.id == filter.albumId) &&
                        (filter.role == null || it.role == filter.role) &&
                        (!filter.invitedOnly || it.isPending)
                },
            )
        }
        .filter { it.albums.isNotEmpty() }
}
