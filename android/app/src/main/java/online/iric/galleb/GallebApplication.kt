package online.iric.galleb

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrl
import online.iric.galleb.auth.ClerkAuthentication
import online.iric.galleb.gallery.MapTiles
import online.iric.galleb.gallery.galleryHttpClient
import online.iric.galleb.gallery.mapHttpClient
import online.iric.galleb.recognition.DeviceFaces
import online.iric.galleb.recognition.RecognitionFiles

open class GallebApplication : Application() {
    lateinit var services: Services
        protected set

    override fun onCreate() {
        super.onCreate()
        services = createServices()
    }

    /** Reads a picture of the demo's film album. */
    protected fun film(name: String): ByteArray = assets.open("sprite-fright/$name").use { it.readBytes() }

    /** Tests replace the connections to Clerk and to the gallery. */
    protected open fun createServices(): Services {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        return Services(
            authentication = ClerkAuthentication(this, BuildConfig.CLERK_PUBLISHABLE_KEY, scope),
            origin = BuildConfig.GALLERY_API_ORIGIN.toHttpUrl(),
            http = galleryHttpClient(),
            scope = scope,
            mapImages = lazy { MapTiles(mapHttpClient(cacheDir.resolve("map"))).imageLoader(this) },
            faces = DeviceFaces(RecognitionFiles(cacheDir.resolve("recognition"))),
            films = ::film,
        )
    }
}
