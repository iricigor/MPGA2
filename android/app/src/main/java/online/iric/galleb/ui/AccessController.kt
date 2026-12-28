package online.iric.galleb.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import online.iric.galleb.gallery.LoadedMembers
import online.iric.galleb.gallery.Member
import online.iric.galleb.gallery.NamedAlbum
import online.iric.galleb.gallery.loadMembers

/**
 * @property data null until every album has answered or failed.
 * @property waiting how many albums are being asked now.
 */
data class AccessState(val data: LoadedMembers? = null, val waiting: Int = 0)

/** Loads who has access to several albums. */
class AccessController(private val scope: CoroutineScope, private val members: suspend (albumId: String) -> List<Member>) {
    private val mutable = MutableStateFlow(AccessState())
    val state = mutable.asStateFlow()
    private var running: Job? = null
    private var asked = emptyList<NamedAlbum>()

    /** Loads the people of these albums. What is known of the same albums stays until all of them have answered. */
    fun load(albums: List<NamedAlbum>): Job {
        running?.let { if (it.isActive && albums == asked) return it }
        if (albums != asked) mutable.value = AccessState()
        asked = albums
        return start(albums, LoadedMembers())
    }

    /** Asks again for the albums that failed. */
    fun retry(): Job? {
        val known = mutable.value.data ?: return null
        if (running?.isActive == true) return running
        return start(known.failed.map { it.album }, known)
    }

    private fun start(albums: List<NamedAlbum>, known: LoadedMembers): Job {
        running?.cancel()
        mutable.update { it.copy(waiting = albums.size) }
        return scope.launch {
            val found = loadMembers(albums, members)
            mutable.value = AccessState(LoadedMembers(known.albums + found.albums, found.failed))
        }.also { running = it }
    }
}
