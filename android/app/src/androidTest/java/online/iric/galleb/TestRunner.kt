package online.iric.galleb

import android.app.Activity
import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Parcel
import androidx.test.runner.AndroidJUnitRunner
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import online.iric.galleb.gallery.MapTiles
import online.iric.galleb.gallery.galleryHttpClient
import online.iric.galleb.recognition.FaceReading
import online.iric.galleb.ui.ViewSettings

/** Runs the app without Clerk and without a network. */
class TestRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader, className: String, context: Context): Application =
        super.newApplication(loader, TestApplication::class.java.name, context)

    /** Android keeps a copy of what was saved. Without it, the restarted activity gets the very same objects. */
    override fun callActivityOnSaveInstanceState(activity: Activity, outState: Bundle) {
        super.callActivityOnSaveInstanceState(activity, outState)
        val parcel = Parcel.obtain()
        try {
            parcel.writeBundle(outState)
            parcel.setDataPosition(0)
            outState.clear()
            outState.putAll(checkNotNull(parcel.readBundle(activity.classLoader)))
        } finally {
            parcel.recycle()
        }
    }
}

class TestApplication : GallebApplication() {
    /** The addresses of the map tiles that the app asked for. */
    val mapRequests = CopyOnWriteArrayList<String>()

    override fun createServices() = fakeServices(FakeSignIn(), FakeGallery())

    /**
     * Has to happen before the test opens the app.
     *
     * @param onThisDay "On this day" moves the albums of the demo down, on a small screen even out of sight.
     * @param faces finds the faces in photos.
     * @param certificate is the one of the only server that is trusted then.
     */
    fun connect(
        signIn: FakeSignIn,
        gallery: FakeGallery,
        onThisDay: Boolean = false,
        faces: FaceReading = FakeFaceReading(),
        certificate: File? = null,
    ) {
        getSharedPreferences(ViewSettings.PREFERENCES, Context.MODE_PRIVATE).edit()
            .putString("on-this-day", "$onThisDay").commit()
        mapRequests.clear()
        services = fakeServices(signIn, gallery, faces, certificate)
    }

    private fun fakeServices(
        signIn: FakeSignIn, gallery: FakeGallery, faces: FaceReading = FakeFaceReading(), certificate: File? = null,
    ) = Services(
        authentication = signIn,
        origin = "https://gallery.example".toHttpUrl(),
        http = galleryHttpClient().newBuilder().addInterceptor(gallery).apply { if (certificate != null) trust(certificate) }.build(),
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        mapImages = lazy { MapTiles(fakeMapService()).imageLoader(this) },
        faces = faces,
        films = ::film,
    )

    private fun OkHttpClient.Builder.trust(file: File) {
        val certificates = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null)
            setCertificateEntry("server", file.inputStream().use(CertificateFactory.getInstance("X.509")::generateCertificate))
        }
        val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(certificates) }.trustManagers
        val context = SSLContext.getInstance("TLS").apply { init(null, managers, null) }
        sslSocketFactory(context.socketFactory, managers.single() as X509TrustManager)
    }

    /** Answers every request for a tile with the same picture. */
    private fun fakeMapService(): OkHttpClient {
        val bitmap = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFFAACCDD.toInt()) }
        val tile = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return OkHttpClient.Builder().addInterceptor { chain ->
            mapRequests += chain.request().url.toString()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(tile.toResponseBody()).build()
        }.build()
    }
}
