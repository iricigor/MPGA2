package online.iric.galleb

import coil3.ImageLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import online.iric.galleb.auth.AuthStatus
import online.iric.galleb.auth.Authentication
import online.iric.galleb.auth.SignInController
import online.iric.galleb.gallery.AlbumDownloads
import online.iric.galleb.gallery.GalleryApi
import online.iric.galleb.gallery.GalleryLink

/**
 * What the screens need from outside the app. Tests pass their own.
 *
 * @property mapImages loads the tiles of the map. Without it, the map stays empty and nothing contacts the map service.
 */
class Services(
    authentication: Authentication,
    origin: HttpUrl,
    http: OkHttpClient,
    scope: CoroutineScope,
    val mapImages: Lazy<ImageLoader?> = lazyOf(null),
) {
    val signIn = SignInController(authentication, scope)
    val api = GalleryApi(origin, http, authentication::token)

    /** The link that brought the user here. It waits until they are signed in, and is null once it is open. */
    val link = MutableStateFlow<GalleryLink?>(null)
    val downloads = AlbumDownloads(scope)

    init {
        // A download ends with the session that it belongs to.
        scope.launch {
            signIn.state.map { it.demo ?: (it.status as? AuthStatus.SignedIn)?.account?.id }.distinctUntilChanged()
                .collect { downloads.clear() }
        }
    }
}
